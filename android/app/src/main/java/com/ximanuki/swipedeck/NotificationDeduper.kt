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
    private const val MAX_TITLE_CODE_POINTS = 80
    private const val MAX_BOT_CODE_POINTS = 64
    private val SUBDIVISION_FLAG_REGEX = Regex(
        "\uD83C\uDFF4(?:[\uDB40][\uDC61-\uDC7A]){2}(?:[\uDB40][\uDC30-\uDC39\uDC61-\uDC7A]){1,4}\uDB40\uDC7F|" +
            "\uD83C\uDFF4(?:[\uDB40][\uDC30-\uDC39]){3}(?:[\uDB40][\uDC30-\uDC39\uDC61-\uDC7A]){1,4}\uDB40\uDC7F",
    )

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
            val safeBot = clipDisplayText(card.bot, MAX_BOT_CODE_POINTS)
            val safeTitle = clipDisplayText(card.title, MAX_TITLE_CODE_POINTS)
            val title = if (channel == NotificationChannelKind.URGENT) {
                if (safeBot.isNotEmpty()) "緊急: $safeBot から質問" else "緊急の新しい質問"
            } else {
                if (safeBot.isNotEmpty()) "$safeBot から新しい質問" else "新しい質問"
            }
            val body = safeTitle.ifEmpty {
                if (channel == NotificationChannelKind.URGENT) "緊急の確認待ち 1 件" else "確認待ち 1 件"
            }
            return title to body
        }

        val lead = urgentNewCard ?: newCards.first()
        val count = maxOf(payload.pendingCount, newCards.size)
        val title = if (channel == NotificationChannelKind.URGENT) {
            "緊急の確認待ち ${count} 件"
        } else {
            "確認待ち ${count} 件"
        }
        val safeBot = clipDisplayText(lead.bot, MAX_BOT_CODE_POINTS)
        val safeTitle = clipDisplayText(lead.title, MAX_TITLE_CODE_POINTS)
        val body = if (safeTitle.isNotEmpty()) {
            val botPrefix = if (safeBot.isNotEmpty()) "$safeBot: " else ""
            val more = count - 1
            if (more > 0) "$botPrefix$safeTitle（ほか ${more} 件）" else "$botPrefix$safeTitle"
        } else {
            if (safeBot.isNotEmpty()) "$safeBot ほか — SwipeDuck で確認してください" else "SwipeDuck で確認してください"
        }
        return title to body
    }

    /**
     * Sanitizes display text for lock-screen decision alerts: drops control characters and invisible
     * Unicode format characters (bidi overrides, zero-width spaces, BOM, stray tags) while preserving
     * ZWJ/ZWNJ and well-formed subdivision flags, collapses whitespace, and clips to [maxCodePoints].
     */
    internal fun clipDisplayText(raw: String, maxCodePoints: Int = MAX_TITLE_CODE_POINTS): String {
        if (raw.isEmpty() || maxCodePoints <= 0) return ""
        val preservedFlags = HashSet<Int>()
        for (match in SUBDIVISION_FLAG_REGEX.findAll(raw)) {
            for (idx in match.range) preservedFlags += idx
        }
        val clean = buildString {
            var pendingSpace = false
            var i = 0
            while (i < raw.length) {
                val cp = raw.codePointAt(i)
                val step = Character.charCount(cp)
                val isSpaceOrControl = Character.isWhitespace(cp) ||
                    Character.isISOControl(cp) ||
                    cp == 0x2028 ||
                    cp == 0x2029
                val isDroppedFormat = !preservedFlags.contains(i) &&
                    cp != 0x200C &&
                    cp != 0x200D &&
                    Character.getType(cp) == Character.FORMAT.toInt()
                when {
                    isDroppedFormat -> Unit
                    isSpaceOrControl -> pendingSpace = isNotEmpty()
                    else -> {
                        if (pendingSpace) append(' ')
                        pendingSpace = false
                        appendCodePoint(cp)
                    }
                }
                i += step
            }
        }
        if (clean.codePointCount(0, clean.length) <= maxCodePoints) return clean
        if (maxCodePoints == 1) return clean.substring(0, clean.offsetByCodePoints(0, 1))
        val end = clean.offsetByCodePoints(0, maxCodePoints - 1)
        return clean.substring(0, end).trimEnd() + "…"
    }
}
