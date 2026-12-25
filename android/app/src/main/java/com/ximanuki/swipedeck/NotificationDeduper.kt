package com.ximanuki.swipedeck

enum class NotificationChannelKind {
    PENDING,
    URGENT,
}

data class NotificationAlert(
    val channel: NotificationChannelKind,
    val title: String,
    val body: String,
    /** The card the text is about. */
    val leadId: String,
    val newCards: List<SummaryCard>,
    val pendingCount: Int,
    val urgentCount: Int,
    /** Set only when this alert stands for a single card with a valid deep-link id. */
    val target: OpenTarget.Card? = null,
)

data class DedupeOutcome(
    val alert: NotificationAlert?,
    val updatedNotifiedIds: Set<String>,
    /** Whether [updatedNotifiedIds] was made from a list of every pending card. Stored with the ids. */
    val idsCoverAll: Boolean,
    val shouldCancelNotifications: Boolean,
)

/**
 * Pure deduplication & channel-routing logic for SWIPEDECK decision card notifications.
 *
 * - Judges by [SummaryPayload.pending], which lists every pending card. A server without it sends only
 *   the first few as `topCards`, and a card behind those stays unnoticed until it moves up.
 * - Remembered ids that do not cover every pending card (v0.6.0 kept the first five, and so does this
 *   app with a server that sends no `pending`) say nothing about the cards behind them. Until a complete
 *   list has been remembered, only a new card among `topCards` is announced and the rest is remembered.
 * - Never notifies the same card ID twice while it remains pending.
 * - Automatically prunes resolved cards when `pendingCount == 0` or a card leaves the list. An
 *   incomplete list (a card source did not answer) proves nothing resolved, so nothing is pruned.
 * - Routes cards marked `irreversible == true` or expiring within 60 seconds to [NotificationChannelKind.URGENT].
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

    /**
     * v0.6.0 kept only the first five ids it announced, but also the last list it received. When that list
     * names every pending card, the user was told of all of them: the ids to compare with are then the
     * kept ones and the list's, and they cover everything. `null` when the list adds nothing to go by: ids
     * that are whole already, no ids at all (nothing was ever announced), or no complete list.
     */
    fun idsFromLastList(notifiedIds: Set<String>, coverAll: Boolean, lastList: PendingCards?): Set<String>? {
        if (notifiedIds.isEmpty() || coverAll || lastList == null || !lastList.complete) return null
        return notifiedIds + lastList.cards.map { it.id }.filter { it.isNotBlank() }
    }

    fun evaluate(
        payload: SummaryPayload,
        previouslyNotifiedIds: Set<String>,
        nowMs: Long = System.currentTimeMillis(),
        /** [DedupeOutcome.idsCoverAll] of the check that left `previouslyNotifiedIds`. */
        previousIdsCoverAll: Boolean = true,
    ): DedupeOutcome {
        val incomplete = payload.pending?.complete == false
        val idsCoverAll = if (incomplete) previousIdsCoverAll else payload.pending != null
        if (payload.pendingCount <= 0) {
            return DedupeOutcome(
                alert = null,
                updatedNotifiedIds = if (incomplete) previouslyNotifiedIds else emptySet(),
                idsCoverAll = idsCoverAll,
                shouldCancelNotifications = true,
            )
        }

        val cards = payload.pending?.cards ?: payload.topCards
        val currentCardIds = cards
            .asSequence()
            .map { it.id }
            .filter { it.isNotBlank() }
            .toSet()

        // Retain only still-active card IDs so resolved cards are forgotten.
        val (retainedIds, absentIds) = previouslyNotifiedIds.partition { it in currentCardIds }
        val judged = if (previousIdsCoverAll || previouslyNotifiedIds.isEmpty()) cards else payload.topCards
        val newCards = judged.filter { it.id.isNotBlank() && it.id !in previouslyNotifiedIds }

        // The bound drops what is no longer listed first. A listed card must stay however many there
        // are (the server limits the list): forgetting one would announce it again at every check.
        val current = retainedIds + (currentCardIds - previouslyNotifiedIds)
        val boundedIds = if (payload.pending == null) {
            current.takeLast(MAX_TRACKED_IDS)
        } else {
            val keep = if (incomplete) (MAX_TRACKED_IDS - current.size).coerceAtLeast(0) else 0
            absentIds.takeLast(keep) + current
        }.toCollection(LinkedHashSet())

        if (newCards.isEmpty()) {
            return DedupeOutcome(
                alert = null,
                updatedNotifiedIds = boundedIds,
                idsCoverAll = idsCoverAll,
                shouldCancelNotifications = false,
            )
        }

        val urgentNewCard = newCards.firstOrNull { isCardUrgent(it, nowMs) }
        val channel = if (urgentNewCard != null) {
            NotificationChannelKind.URGENT
        } else {
            NotificationChannelKind.PENDING
        }

        return DedupeOutcome(
            alert = alertFor(payload, newCards, urgentNewCard, channel),
            updatedNotifiedIds = boundedIds,
            idsCoverAll = idsCoverAll,
            shouldCancelNotifications = false,
        )
    }

    /**
     * What a notification that is still showing should say now that cards were answered: the same card
     * while it waits, else another one. `null` when no pending card is known.
     */
    fun refresh(
        payload: SummaryPayload,
        shownLeadId: String?,
        shownChannel: NotificationChannelKind,
        nowMs: Long = System.currentTimeMillis(),
    ): NotificationAlert? {
        val cards = (payload.pending?.cards ?: payload.topCards).filter { it.id.isNotBlank() }
        val lead = cards.firstOrNull { it.id == shownLeadId }
            ?: cards.firstOrNull { isCardUrgent(it, nowMs) }
            ?: cards.lastOrNull()
            ?: return null
        val urgent = shownChannel == NotificationChannelKind.URGENT && isCardUrgent(lead, nowMs)
        val channel = if (urgent) NotificationChannelKind.URGENT else NotificationChannelKind.PENDING
        return alertFor(payload, listOf(lead), lead.takeIf { urgent }, channel)
    }

    private fun alertFor(
        payload: SummaryPayload,
        cards: List<SummaryCard>,
        urgentCard: SummaryCard?,
        channel: NotificationChannelKind,
    ): NotificationAlert {
        val (title, body) = formatMessage(payload, cards, urgentCard, channel)
        val leadId = (urgentCard ?: cards.first()).id
        return NotificationAlert(
            channel = channel,
            title = title,
            body = body,
            leadId = leadId,
            newCards = cards,
            pendingCount = payload.pendingCount,
            urgentCount = payload.urgentCount,
            target = cards.singleOrNull()?.let { OpenTarget.card(it.id) },
        )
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
            val body = card.ask.ifBlank { titleCore }
            return title to body
        }

        val lead = urgentNewCard ?: newCards.first()
        val count = maxOf(payload.pendingCount, newCards.size)
        val title = if (channel == NotificationChannelKind.URGENT) {
            "緊急の確認待ち ${count} 件"
        } else {
            "確認待ち ${count} 件"
        }
        val botPrefix = if (lead.bot.isNotBlank()) "${lead.bot}: " else ""
        val headline = lead.title.ifBlank { lead.ask.ifBlank { "SWIPEDECK で確認してください" } }
        val askSuffix = if (lead.title.isNotBlank() && lead.ask.isNotBlank() && lead.ask != lead.title) {
            " — ${lead.ask}"
        } else {
            ""
        }
        val body = "$botPrefix$headline$askSuffix"
        return title to body
    }
}
