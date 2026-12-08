package com.ximanuki.swipedeck

import org.junit.Assert.assertEquals
import org.junit.Test

class LiveMonitorBackoffTest {

    @Test
    fun immediateEofTriggersExponentialBackoffUpToMax() {
        var backoff = 0L

        backoff = LiveMonitorService.computeNextBackoffMs(backoff, openDurationMs = 0L, connected = true)
        assertEquals(2_000L, backoff)

        backoff = LiveMonitorService.computeNextBackoffMs(backoff, openDurationMs = 5L, connected = true)
        assertEquals(4_000L, backoff)

        backoff = LiveMonitorService.computeNextBackoffMs(backoff, openDurationMs = 1_000L, connected = true)
        assertEquals(8_000L, backoff)

        backoff = LiveMonitorService.computeNextBackoffMs(backoff, openDurationMs = 15_000L, connected = true)
        assertEquals(16_000L, backoff)

        backoff = LiveMonitorService.computeNextBackoffMs(backoff, openDurationMs = 29_999L, connected = true)
        assertEquals(32_000L, backoff)

        backoff = LiveMonitorService.computeNextBackoffMs(backoff, openDurationMs = 100L, connected = true)
        assertEquals(60_000L, backoff)

        // Remains capped at MAX_BACKOFF_MS on continued immediate EOFs.
        backoff = LiveMonitorService.computeNextBackoffMs(backoff, openDurationMs = 0L, connected = true)
        assertEquals(60_000L, backoff)
    }

    @Test
    fun healthyConnectionAtOrAbove30SecondsResetsBackoff() {
        val atThreshold = LiveMonitorService.computeNextBackoffMs(
            currentBackoffMs = 60_000L,
            openDurationMs = 30_000L,
            connected = true,
        )
        assertEquals(LiveMonitorService.INITIAL_BACKOFF_MS, atThreshold)

        val longHealthy = LiveMonitorService.computeNextBackoffMs(
            currentBackoffMs = 32_000L,
            openDurationMs = 120_000L,
            connected = true,
        )
        assertEquals(LiveMonitorService.INITIAL_BACKOFF_MS, longHealthy)
    }

    @Test
    fun failedConnectNeverResetsBackoffEvenIfSlow() {
        val next = LiveMonitorService.computeNextBackoffMs(
            currentBackoffMs = 8_000L,
            openDurationMs = 45_000L,
            connected = false,
        )
        assertEquals(16_000L, next)
    }
}
