package com.ximanuki.swipedeck

enum class NotificationChannelKind {
    PENDING,
    URGENT,
}

data class NotificationAlert(
    val channel: NotificationChannelKind,
    val title: String,
    val body: String,
    val newCards: List<SummaryCard>,
    val pendingCount: Int,
    val urgentCount: Int,
    /** Set only when this alert stands for exactly one card with a valid deep-link id. */
    val target: OpenTarget.Card? = null,
)

data class DedupeOutcome(
    val alert: NotificationAlert?,
    val updatedNotifiedIds: Set<String>,
    val shouldCancelNotifications: Boolean,
)

/**
 * Pure deduplication & channel-routing logic for SWIPEDECK decision card notifications.
 *
 * - Never notifies the same card ID twice while it remains pending.
 * - Automatically prunes resolved cards when `pendingCount == 0` or a card leaves `topCards`.
 * - Routes cards marked `irreversible == true` or expiring within 60 seconds to [NotificationChannelKind.URGENT].
 * - Notification text goes up to the question title (#411 owner decision); the question body
 *   (`ask`) is never shown on the lock screen or in the shade.
 */
object NotificationDeduper {

    const val URGENT_EXPIRY_WINDOW_MS = 60_000L
    const val MAX_TRACKED_IDS = NotificationPrefsStore.MAX_NOTIFIED_IDS

    fun isCardUrgent(card: SummaryCard, nowMs: Long): Boolean {
        if (card.irreversible) return true
        val expiresAt = card.expiresAt ?: return false
        if (expiresAt <= 0L) return false
        return (expiresAt - nowMs) <= URGENT_EXPIRY_WINDOW_MS
    }

    fun evaluate(
        payload: SummaryPayload,
        previouslyNotifiedIds: Set<String>,
        nowMs: Long = System.currentTimeMillis(),
    ): DedupeOutcome {
        if (payload.pendingCount <= 0) {
            return DedupeOutcome(
                alert = null,
                updatedNotifiedIds = emptySet(),
                shouldCancelNotifications = true,
            )
        }

        val currentCardIds = payload.topCards
            .asSequence()
            .map { it.id }
            .filter { it.isNotBlank() }
            .toSet()

        // Retain only still-active card IDs so resolved cards are forgotten.
        val retainedIds = previouslyNotifiedIds
            .asSequence()
            .filter { it in currentCardIds }
            .toCollection(LinkedHashSet())

        val newCards = payload.topCards.filter { it.id.isNotBlank() && it.id !in retainedIds }

        val mergedIds = LinkedHashSet<String>(retainedIds.size + newCards.size).apply {
            addAll(retainedIds)
            newCards.forEach { add(it.id) }
        }
        val boundedIds = if (mergedIds.size <= MAX_TRACKED_IDS) {
            mergedIds
        } else {
            LinkedHashSet(mergedIds.toList().takeLast(MAX_TRACKED_IDS))
        }

        if (newCards.isEmpty()) {
            return DedupeOutcome(
                alert = null,
                updatedNotifiedIds = boundedIds,
                shouldCancelNotifications = false,
            )
        }

        val urgentNewCard = newCards.firstOrNull { isCardUrgent(it, nowMs) }
        val channel = if (urgentNewCard != null) {
            NotificationChannelKind.URGENT
        } else {
            NotificationChannelKind.PENDING
        }

        val (title, body) = formatMessage(
            payload = payload,
            newCards = newCards,
            urgentNewCard = urgentNewCard,
            channel = channel,
        )

        return DedupeOutcome(
            alert = NotificationAlert(
                channel = channel,
                title = title,
                body = body,
                newCards = newCards,
                pendingCount = payload.pendingCount,
                urgentCount = payload.urgentCount,
                target = newCards.singleOrNull()?.let { OpenTarget.card(it.id) },
            ),
            updatedNotifiedIds = boundedIds,
            shouldCancelNotifications = false,
        )
    }

    /**
     * True when none of the cards behind the shown notification is waiting any more. Only decided
     * while `topCards` lists every pending card; a card that merely fell out of the top 5 stays.
     */
    fun postedCardsResolved(payload: SummaryPayload, postedIds: Set<String>): Boolean {
        if (postedIds.isEmpty()) return false
        if (payload.pendingCount > payload.topCards.size) return false
        return payload.topCards.none { it.id in postedIds }
    }

    private fun formatMessage(
        payload: SummaryPayload,
        newCards: List<SummaryCard>,
        urgentNewCard: SummaryCard?,
        channel: NotificationChannelKind,
    ): Pair<String, String> {
        if (newCards.size == 1 && payload.pendingCount <= 1) {
            val card = newCards.first()
            val botPrefix = if (card.bot.isNotBlank()) "${card.bot}: " else ""
            val titleCore = card.title.ifBlank { "確認待ちカード" }
            val title = "$botPrefix$titleCore"
            return title to "新しい質問が届きました"
        }

        val lead = urgentNewCard ?: newCards.first()
        val count = maxOf(payload.pendingCount, newCards.size)
        val title = if (channel == NotificationChannelKind.URGENT) {
            "緊急の確認待ち ${count} 件"
        } else {
            "確認待ち ${count} 件"
        }
        val botPrefix = if (lead.bot.isNotBlank()) "${lead.bot}: " else ""
        val headline = lead.title.ifBlank { "SWIPEDECK で確認してください" }
        return title to "$botPrefix$headline"
    }
}
