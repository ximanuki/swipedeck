package com.ximanuki.swipedeck

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

data class WidgetDisplayState(
    val pendingCount: Int,
    val urgentCount: Int,
    val hasPending: Boolean,
    val hasUrgent: Boolean,
    val countText: String,
    val statusCaption: String,
    val headline: String,
    val subline: String,
    val updatedLabel: String,
)

/**
 * Pure formatting logic for [SwipedeckWidgetProvider] and widget preview components.
 */
object WidgetStateFormatter {

    fun format(
        payload: SummaryPayload?,
        lastUpdatedAtMs: Long,
        hasServerConfigured: Boolean = true,
        timeZone: TimeZone = TimeZone.getDefault(),
    ): WidgetDisplayState {
        val updatedLabel = formatTimestamp(lastUpdatedAtMs, timeZone)

        if (!hasServerConfigured) {
            return WidgetDisplayState(
                pendingCount = 0,
                urgentCount = 0,
                hasPending = false,
                hasUrgent = false,
                countText = "0",
                statusCaption = "SETUP",
                headline = "サーバー未設定",
                subline = "タップして接続先を設定",
                updatedLabel = updatedLabel,
            )
        }

        if (payload == null) {
            return WidgetDisplayState(
                pendingCount = 0,
                urgentCount = 0,
                hasPending = false,
                hasUrgent = false,
                countText = "0",
                statusCaption = "SYNC",
                headline = "確認待ちなし",
                subline = "All clear",
                updatedLabel = updatedLabel,
            )
        }

        val pending = maxOf(0, payload.pendingCount)
        val urgent = maxOf(0, payload.urgentCount)

        if (pending == 0) {
            return WidgetDisplayState(
                pendingCount = 0,
                urgentCount = 0,
                hasPending = false,
                hasUrgent = false,
                countText = "0",
                statusCaption = "CLEAR",
                headline = "確認待ちなし",
                subline = "All clear",
                updatedLabel = updatedLabel,
            )
        }

        val topCard = payload.topCards.firstOrNull { it.irreversible }
            ?: payload.topCards.firstOrNull()

        val countText = if (pending > 99) "99+" else pending.toString()
        val statusCaption = if (urgent > 0) "URGENT $urgent" else "PENDING"

        val headline = when {
            topCard == null -> "確認待ち ${pending} 件"
            topCard.bot.isNotBlank() && topCard.title.isNotBlank() -> "${topCard.bot} · ${topCard.title}"
            topCard.bot.isNotBlank() -> topCard.bot
            topCard.title.isNotBlank() -> topCard.title
            else -> "確認待ちカード"
        }

        val extraCount = pending - 1
        val sublineBase = when {
            topCard == null -> "タップして確認"
            topCard.ask.isNotBlank() -> topCard.ask
            topCard.title.isNotBlank() && topCard.bot.isNotBlank() -> topCard.title
            else -> "SWIPEDECK で確認"
        }
        val subline = if (extraCount > 0) {
            "$sublineBase (+${extraCount}件)"
        } else {
            sublineBase
        }

        return WidgetDisplayState(
            pendingCount = pending,
            urgentCount = urgent,
            hasPending = true,
            hasUrgent = urgent > 0,
            countText = countText,
            statusCaption = statusCaption,
            headline = headline,
            subline = subline,
            updatedLabel = updatedLabel,
        )
    }

    internal fun formatTimestamp(epochMs: Long, timeZone: TimeZone = TimeZone.getDefault()): String {
        if (epochMs <= 0L) return "--:--"
        val formatter = SimpleDateFormat("HH:mm", Locale.US).apply {
            this.timeZone = timeZone
        }
        return formatter.format(Date(epochMs))
    }
}
