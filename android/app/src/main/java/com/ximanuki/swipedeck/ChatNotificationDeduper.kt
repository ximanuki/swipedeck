package com.ximanuki.swipedeck

data class ChatDedupState(
    /** Legacy mode: newest reply timestamp already handled, per channel key (v0.6.1 servers without serverSeq). */
    val notifiedAt: Map<String, Long> = emptyMap(),
    /** Currently posted per-channel notifications (`channelKey -> at`). */
    val posted: Map<String, Long> = emptyMap(),
    /**
     * Legacy mode: replies at or before this time were already waiting at the first check (or server switch)
     * and are never announced. Null until that first legacy check has happened.
     */
    val baselineAt: Long? = 0L,
    /** Seq mode: newest reply `seq` already handled, per channel key (plus [ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY]). */
    val notifiedSeq: Map<String, Long> = emptyMap(),
    /** Seq mode: server `serverSeq` recorded at initial/upgrade baseline (never shrinks except on full server data wipe). */
    val baselineSeq: Long? = null,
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
    /** True when totalUnread == 0 (or reset) and all posted chat notifications should be cancelled. */
    val cancelAll: Boolean = false,
)

/**
 * Pure deduplication for agent-reply notifications.
 *
 * - Uses monotonic server sequence numbers ([SummaryChat.serverSeq] / [SummaryChatReply.seq]) whenever
 *   the server provides them, eliminating all wall-clock rollback and catch-up anomalies.
 * - Falls back to timestamp-based deduplication ([SummaryChatReply.at] / [SummaryChat.latest]) on older
 *   v0.6.1 servers that omit `serverSeq`.
 * - Cancels only channels that disappeared from a complete unread list (never prematurely cancels
 *   channels omitted from a truncated list when `complete == false`).
 * - The first check (fresh install, upgrade, re-enable, server switch, or legacy->seq server upgrade)
 *   records a silent baseline so existing unread replies never burst.
 */
object ChatNotificationDeduper {

    const val MAX_TRACKED_CHANNELS = NotificationPrefsStore.MAX_NOTIFIED_IDS
    /** Synthetic channel key for the aggregate overflow notification (never matches a 32-hex channel key). */
    const val OVERFLOW_CHANNEL_KEY = "__overflow__"
    private const val TEXT_MAX_CODE_POINTS = 80

    internal data class BoundedChannels(val kept: Map<String, Long>, val maxEvicted: Long)

    fun evaluate(chat: SummaryChat?, state: ChatDedupState, serverTime: Long = 0L): ChatDedupOutcome {
        if (chat == null) return ChatDedupOutcome(emptyList(), state)
        return if (chat.serverSeq != null) {
            evaluateSeq(chat, state)
        } else {
            evaluateLegacyAt(chat, state, serverTime)
        }
    }

    private fun evaluateSeq(chat: SummaryChat, state: ChatDedupState): ChatDedupOutcome {
        val serverSeq = chat.serverSeq!!
        val prevNotifiedAllMax = state.notifiedSeq.values.maxOrNull() ?: 0L

        if (chat.totalUnread <= 0) {
            val prevBaseline = state.baselineSeq
            val isReset = prevBaseline == null || serverSeq < maxOf(prevBaseline, prevNotifiedAllMax)
            val nextBaseline = if (isReset) serverSeq else maxOf(prevBaseline, serverSeq)
            val nextNotifiedSeq = if (isReset) emptyMap() else state.notifiedSeq
            return ChatDedupOutcome(
                alerts = emptyList(),
                state = state.copy(
                    notifiedSeq = nextNotifiedSeq,
                    posted = emptyMap(),
                    baselineSeq = nextBaseline,
                ),
                cancelChannelKeys = state.posted.keys + OVERFLOW_CHANNEL_KEY,
                cancelAll = true,
            )
        }

        val rawItems = chat.channels ?: listOfNotNull(chat.latest)
        val validItems = LinkedHashMap<String, SummaryChatReply>()
        for (item in rawItems) {
            if (!OpenTarget.isChannelKey(item.channelKey)) continue
            val existing = validItems[item.channelKey]
            val itemSeq = item.seq ?: 0L
            val existingSeq = existing?.seq ?: -1L
            if (existing == null || itemSeq > existingSeq || (itemSeq == existingSeq && item.at > existing.at)) {
                validItems[item.channelKey] = item
            }
        }
        if (validItems.isEmpty()) return ChatDedupOutcome(emptyList(), state)

        val overflowCount = if (chat.channels != null && !chat.complete) {
            ((chat.totalChannels ?: chat.totalUnread) - validItems.size).coerceAtLeast(0)
        } else {
            0
        }
        val overflowSeq = if (overflowCount > 0) {
            chat.overflowLatestSeq ?: validItems.values.mapNotNull { it.seq }.minOrNull() ?: 0L
        } else {
            0L
        }
        val overflowAt = if (overflowCount > 0) {
            chat.overflowLatestAt ?: validItems.values.minOfOrNull { it.at } ?: 0L
        } else {
            0L
        }
        val effectiveServerSeq = maxOf(
            serverSeq,
            validItems.values.maxOf { it.seq ?: 0L },
            overflowSeq,
        )

        // First seq check (fresh install, update, re-enable, server switch, or legacy->seq server upgrade):
        // silently baseline at effectiveServerSeq so existing unread replies never burst.
        val storedBaseline = state.baselineSeq
        if (storedBaseline == null) {
            return ChatDedupOutcome(
                alerts = emptyList(),
                state = state.copy(
                    notifiedSeq = emptyMap(),
                    baselineSeq = effectiveServerSeq,
                ),
            )
        }

        // Exceptional server data reset (e.g. ledger deleted on server): re-baseline silently instead of staying mute.
        if (effectiveServerSeq < maxOf(storedBaseline, prevNotifiedAllMax)) {
            val hadPosted = state.posted.isNotEmpty()
            return ChatDedupOutcome(
                alerts = emptyList(),
                state = state.copy(
                    notifiedSeq = emptyMap(),
                    posted = emptyMap(),
                    baselineSeq = effectiveServerSeq,
                ),
                cancelChannelKeys = if (hadPosted) state.posted.keys + OVERFLOW_CHANNEL_KEY else emptySet(),
                cancelAll = hadPosted,
            )
        }

        val mergedNotified = LinkedHashMap(state.notifiedSeq)
        val prevOverflowNotifiedSeq = state.notifiedSeq[OVERFLOW_CHANNEL_KEY] ?: 0L
        // Monotonic seq needs no wall-clock filtering: the max across all individually notified channels is exact.
        val prevNotifiedMaxSeq = state.notifiedSeq.entries
            .filter { it.key != OVERFLOW_CHANNEL_KEY }
            .maxOfOrNull { it.value } ?: 0L

        val alerts = ArrayList<ChatAlert>()
        for (item in validItems.values) {
            val itemSeq = item.seq ?: 0L
            val seenSeq = maxOf(storedBaseline, mergedNotified[item.channelKey] ?: 0L)
            if (itemSeq <= seenSeq) continue
            if (itemSeq <= prevOverflowNotifiedSeq) {
                mergedNotified[item.channelKey] = maxOf(mergedNotified[item.channelKey] ?: 0L, itemSeq)
                continue
            }
            mergedNotified[item.channelKey] = itemSeq
            alerts += buildChatAlert(item)
        }

        if (
            overflowCount > 0 &&
            overflowSeq > maxOf(storedBaseline, prevNotifiedMaxSeq, prevOverflowNotifiedSeq)
        ) {
            mergedNotified[OVERFLOW_CHANNEL_KEY] = overflowSeq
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
            if (chat.complete) {
                for (channelKey in state.posted.keys) {
                    if (channelKey == OVERFLOW_CHANNEL_KEY) continue
                    if (channelKey !in validItems) {
                        cancelKeys += channelKey
                        remainingPosted.remove(channelKey)
                    }
                }
            }
        } else {
            val latest = validItems.values.first()
            for ((channelKey, postedAt) in state.posted) {
                if (channelKey == OVERFLOW_CHANNEL_KEY) continue
                if (postedAt > latest.at || (postedAt == latest.at && channelKey != latest.channelKey)) {
                    cancelKeys += channelKey
                    remainingPosted.remove(channelKey)
                }
            }
        }

        val protectedKeys = validItems.keys + remainingPosted.keys + OVERFLOW_CHANNEL_KEY
        val bounded = if (mergedNotified != state.notifiedSeq || mergedNotified.size > MAX_TRACKED_CHANNELS) {
            boundChannelsWithEviction(mergedNotified, protectedKeys)
        } else {
            BoundedChannels(state.notifiedSeq, 0L)
        }
        val nextBaselineSeq = maxOf(storedBaseline, bounded.maxEvicted)
        return ChatDedupOutcome(
            alerts = alerts,
            state = state.copy(
                notifiedSeq = bounded.kept,
                posted = remainingPosted,
                baselineSeq = nextBaselineSeq,
            ),
            cancelChannelKeys = cancelKeys,
            cancelAll = false,
        )
    }

    /** Legacy timestamp-based path for older v0.6.1 servers that do not send `serverSeq`. */
    private fun evaluateLegacyAt(chat: SummaryChat, state: ChatDedupState, serverTime: Long): ChatDedupOutcome {
        if (chat.totalUnread <= 0) {
            val nextBaseline = state.baselineAt ?: serverTime.coerceAtLeast(0L)
            return ChatDedupOutcome(
                alerts = emptyList(),
                state = state.copy(posted = emptyMap(), baselineAt = nextBaseline),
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

        val storedBaseline = state.baselineAt
        if (storedBaseline == null) {
            val baseline = maxOf(validItems.values.maxOf { it.at }, overflowAt)
            val initialNotified = LinkedHashMap(state.notifiedAt)
            if (overflowCount > 0 && overflowAt > 0L) {
                initialNotified[OVERFLOW_CHANNEL_KEY] = maxOf(initialNotified[OVERFLOW_CHANNEL_KEY] ?: 0L, overflowAt)
            }
            val bounded = boundChannels(initialNotified, validItems.keys + OVERFLOW_CHANNEL_KEY)
            return ChatDedupOutcome(
                alerts = emptyList(),
                state = state.copy(notifiedAt = bounded, baselineAt = baseline),
            )
        }

        val mergedNotified = LinkedHashMap(state.notifiedAt)
        val prevNotifiedMax = state.notifiedAt.entries
            .filter { it.key != OVERFLOW_CHANNEL_KEY }
            .maxOfOrNull { it.value } ?: 0L
        val prevOverflowNotifiedAt = state.notifiedAt[OVERFLOW_CHANNEL_KEY] ?: 0L

        val alerts = ArrayList<ChatAlert>()
        for (item in validItems.values) {
            val seenAt = maxOf(mergedNotified[item.channelKey] ?: 0L, storedBaseline)
            if (item.at <= seenAt) continue
            if (prevOverflowNotifiedAt > 0L && item.at <= prevOverflowNotifiedAt) {
                mergedNotified[item.channelKey] = maxOf(mergedNotified[item.channelKey] ?: 0L, item.at)
                continue
            }
            mergedNotified[item.channelKey] = item.at
            alerts += buildChatAlert(item)
        }

        if (
            overflowCount > 0 &&
            overflowAt > maxOf(storedBaseline, prevNotifiedMax, prevOverflowNotifiedAt)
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
            val latest = validItems.values.first()
            for ((channelKey, postedAt) in state.posted) {
                if (channelKey == OVERFLOW_CHANNEL_KEY) continue
                if (postedAt > latest.at || (postedAt == latest.at && channelKey != latest.channelKey)) {
                    cancelKeys += channelKey
                    remainingPosted.remove(channelKey)
                }
            }
        }

        val protectedKeys = validItems.keys + remainingPosted.keys + OVERFLOW_CHANNEL_KEY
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
                baselineAt = storedBaseline,
            ),
            cancelChannelKeys = cancelKeys,
            cancelAll = false,
        )
    }

    private fun buildChatAlert(item: SummaryChatReply): ChatAlert {
        val body = clip(item.text.orEmpty())
            .ifEmpty { clip(item.channelLabel.orEmpty()) }
            .ifEmpty { "新しい返信が届きました" }
        return ChatAlert(
            channelKey = item.channelKey,
            // Keep raw sender name for deep-link matching; only tidy whitespace for the title.
            target = OpenTarget.chat(item.agent, item.channelKey),
            at = item.at,
            title = "${clip(item.agent)} から返信",
            body = body,
        )
    }

    /**
     * At most [MAX_TRACKED_CHANNELS] entries (unless [protectedKeys] itself exceeds the cap).
     * Active/protected keys are always retained first so currently unread, posted, or overflow
     * watermarks are never evicted. Returns the highest value evicted (0L if none).
     */
    internal fun boundChannelsWithEviction(
        times: Map<String, Long>,
        protectedKeys: Set<String> = emptySet(),
    ): BoundedChannels {
        if (times.size <= MAX_TRACKED_CHANNELS) return BoundedChannels(times, 0L)
        val active = LinkedHashMap<String, Long>()
        val inactive = ArrayList<Map.Entry<String, Long>>()
        for (entry in times.entries) {
            if (entry.key in protectedKeys) active[entry.key] = entry.value
            else inactive += entry
        }
        val remaining = (MAX_TRACKED_CHANNELS - active.size).coerceAtLeast(0)
        val sortedInactive = inactive.sortedByDescending { it.value }
        val keptInactive = sortedInactive.take(remaining)
        val maxEvicted = sortedInactive.drop(remaining).maxOfOrNull { it.value } ?: 0L
        val out = LinkedHashMap<String, Long>(active.size + keptInactive.size)
        out.putAll(active)
        for (entry in keptInactive) out[entry.key] = entry.value
        return BoundedChannels(out, maxEvicted)
    }

    internal fun boundChannels(
        times: Map<String, Long>,
        protectedKeys: Set<String> = emptySet(),
    ): Map<String, Long> = boundChannelsWithEviction(times, protectedKeys).kept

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
