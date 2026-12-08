package com.ximanuki.swipedeck

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.TimeZone

class WidgetStateFormatterTest {

    private val utc = TimeZone.getTimeZone("UTC")

    @Test
    fun formatsEmptyStateCleanly() {
        val payload = SummaryPayload(
            ok = true,
            pendingCount = 0,
            urgentCount = 0,
            topCards = emptyList(),
            activeWork = emptyList(),
            serverTime = 0L,
        )
        val state = WidgetStateFormatter.format(
            payload = payload,
            lastUpdatedAtMs = 0L,
            hasServerConfigured = true,
            timeZone = utc,
        )

        assertFalse(state.hasPending)
        assertFalse(state.hasUrgent)
        assertEquals("0", state.countText)
        assertEquals("CLEAR", state.statusCaption)
        assertEquals("確認待ちなし", state.headline)
        assertEquals("All clear", state.subline)
        assertEquals("--:--", state.updatedLabel)
    }

    @Test
    fun formatsSinglePendingCardWithoutExtraSuffix() {
        val payload = SummaryPayload(
            ok = true,
            pendingCount = 1,
            urgentCount = 0,
            topCards = listOf(
                SummaryCard(
                    id = "189:c1",
                    source = "orca",
                    bot = "Forge",
                    title = "PR #42 をマージ",
                    ask = "main への反映を許可しますか？",
                    irreversible = false,
                    expiresAt = null,
                    updatedAt = 100L,
                ),
            ),
            activeWork = emptyList(),
            serverTime = 100L,
        )
        // 2026-01-01 09:41:00 UTC = 1767260460000L
        val state = WidgetStateFormatter.format(
            payload = payload,
            lastUpdatedAtMs = 1_767_260_460_000L,
            hasServerConfigured = true,
            timeZone = utc,
        )

        assertTrue(state.hasPending)
        assertFalse(state.hasUrgent)
        assertEquals("1", state.countText)
        assertEquals("PENDING", state.statusCaption)
        assertEquals("Forge · PR #42 をマージ", state.headline)
        assertEquals("main への反映を許可しますか？", state.subline)
        assertEquals("09:41", state.updatedLabel)
    }

    @Test
    fun formatsMultiPendingAndPrioritizesUrgentCard() {
        val payload = SummaryPayload(
            ok = true,
            pendingCount = 3,
            urgentCount = 1,
            topCards = listOf(
                SummaryCard(
                    id = "c1",
                    source = "orca",
                    bot = "Review",
                    title = "ドキュメント確認",
                    ask = "更新を承認しますか？",
                    irreversible = false,
                    expiresAt = null,
                    updatedAt = 100L,
                ),
                SummaryCard(
                    id = "c2",
                    source = "orca",
                    bot = "Deploy",
                    title = "本番リリース実行",
                    ask = "production へデプロイしますか？",
                    irreversible = true,
                    expiresAt = null,
                    updatedAt = 200L,
                ),
            ),
            activeWork = emptyList(),
            serverTime = 200L,
        )
        val state = WidgetStateFormatter.format(
            payload = payload,
            lastUpdatedAtMs = 1_767_260_460_000L,
            hasServerConfigured = true,
            timeZone = utc,
        )

        assertTrue(state.hasPending)
        assertTrue(state.hasUrgent)
        assertEquals("3", state.countText)
        assertEquals("URGENT 1", state.statusCaption)
        assertEquals("Deploy · 本番リリース実行", state.headline)
        assertEquals("production へデプロイしますか？ (+2件)", state.subline)
    }

    @Test
    fun formatsUnconfiguredServerState() {
        val state = WidgetStateFormatter.format(
            payload = null,
            lastUpdatedAtMs = 0L,
            hasServerConfigured = false,
            timeZone = utc,
        )

        assertFalse(state.hasPending)
        assertEquals("SETUP", state.statusCaption)
        assertEquals("サーバー未設定", state.headline)
    }
}
