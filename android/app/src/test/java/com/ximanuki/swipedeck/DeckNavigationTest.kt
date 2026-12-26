package com.ximanuki.swipedeck

import android.webkit.WebViewClient
import org.junit.Assert.*
import org.junit.Test

class DeckNavigationTest {
    @Test fun discardGuard() {
        assertFalse(confirmDiscard("false", true, false))
        assertTrue(confirmDiscard("true", true, false))
        assertTrue(confirmDiscard(null, true, false))
        assertTrue(confirmDiscard("null", true, false))
        assertFalse(confirmDiscard(null, false, false))
        assertTrue(confirmDiscard("false", true, true))
    }

    @Test fun onlyTemporaryFailuresRetry() {
        for (code in listOf(WebViewClient.ERROR_HOST_LOOKUP, WebViewClient.ERROR_CONNECT,
            WebViewClient.ERROR_TIMEOUT, WebViewClient.ERROR_IO, WebViewClient.ERROR_UNKNOWN)) {
            assertTrue(LoadFailure.web(code, "").transient)
        }
        assertTrue(LoadFailure.http(503).transient)
        for (code in listOf(401, 403)) assertEquals(LoadFailure.AUTH, LoadFailure.http(code))
        assertEquals(LoadFailure.ADDRESS, LoadFailure.http(404))
        assertFalse(LoadFailure.web(WebViewClient.ERROR_BAD_URL, "").transient)
        assertFalse(LoadFailure.web(WebViewClient.ERROR_FAILED_SSL_HANDSHAKE, "").transient)
        assertFalse(LoadFailure.web(-1, "net::ERR_CERT_DATE_INVALID").transient)
    }

    @Test fun boundedRetriesIgnoreLateAndDuplicateResults() {
        val plan = RecoveryPlan()
        assertNull(plan.begin())
        plan.start()
        assertEquals(listOf(1, 2, 4, 8, 16, 32, 60, 60), List(8) { (plan.nextDelay() / 1000).toInt() })
        val first = plan.begin()!!
        assertNull(plan.begin())
        plan.stop()
        assertNull(plan.begin())
        plan.start()
        val next = plan.begin()!!
        assertFalse(plan.complete(first))
        assertTrue(plan.complete(next))
        assertFalse(plan.complete(next))
        plan.stop(reset = true)
        assertEquals(1000L, plan.nextDelay())
    }

    @Test fun nativeFirstAndOnlyCommittedGesturesPop() {
        fun destination(full: Boolean = false, qr: Boolean = false, setup: Boolean = false,
            layer: Boolean = false, history: Boolean = false) =
            backDestination(full, qr, setup, true, layer, history)
        assertEquals(BackDestination.FULLSCREEN, destination(true, true, true, true, true))
        assertEquals(BackDestination.QR, destination(false, true, true, true, true))
        assertEquals(BackDestination.SETUP, destination(setup = true, layer = true))
        assertEquals(BackDestination.OVERLAY, destination(layer = true, history = true))
        assertEquals(BackDestination.HISTORY, destination(history = true))
        assertEquals(BackDestination.SYSTEM, destination())
        val preview = BackPreview()
        preview.begin(BackDestination.QR)
        assertNull(preview.commit(BackDestination.SETUP))
        preview.begin(BackDestination.QR)
        preview.cancel()
        // The next ordinary button press must not inherit the cancelled preview.
        assertEquals(BackDestination.OVERLAY, preview.commit(BackDestination.OVERLAY))
    }
}
