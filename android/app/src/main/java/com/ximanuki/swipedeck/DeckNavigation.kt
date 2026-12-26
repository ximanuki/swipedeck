package com.ximanuki.swipedeck

import android.webkit.WebViewClient

enum class LoadFailure(val transient: Boolean) {
    NETWORK(true), SERVER(true), AUTH(false), CERTIFICATE(false), ADDRESS(false);

    companion object {
        fun http(status: Int) = when (status) {
            401, 403, 407 -> AUTH
            in 500..599, 408 -> SERVER
            else -> ADDRESS
        }

        fun web(code: Int, description: String) = when {
            code == WebViewClient.ERROR_FAILED_SSL_HANDSHAKE ||
                "ERR_CERT_" in description || "ERR_SSL_" in description -> CERTIFICATE
            code == WebViewClient.ERROR_AUTHENTICATION || code == WebViewClient.ERROR_PROXY_AUTHENTICATION ||
                code == WebViewClient.ERROR_UNSUPPORTED_AUTH_SCHEME -> AUTH
            code == WebViewClient.ERROR_BAD_URL || code == WebViewClient.ERROR_UNSUPPORTED_SCHEME ||
                code == WebViewClient.ERROR_REDIRECT_LOOP || "ERR_CLEARTEXT_NOT_PERMITTED" in description ||
                "ERR_INVALID_URL" in description -> ADDRESS
            else -> NETWORK
        }
    }
}

/** One ticket per probe. Invalidating a ticket also silences late network completions. */
internal class RecoveryPlan {
    private var generation = 0L
    private var probing = false
    private var delay = 1_000L
    var running = false
        private set

    fun start() {
        running = true
    }

    fun begin(): Long? {
        if (!running || probing) return null
        probing = true
        return ++generation
    }

    fun complete(ticket: Long): Boolean {
        if (ticket != generation || !probing || !running) return false
        probing = false
        return true
    }

    // Keep backing off even if /api/health works but the main page still returns 5xx.
    fun nextDelay(): Long = delay.also { delay = (delay * 2).coerceAtMost(60_000L) }

    fun stop(reset: Boolean = false) {
        running = false
        probing = false
        generation++
        if (reset) delay = 1_000L
    }
}

internal fun confirmDiscard(webResult: String?, loaded: Boolean, nativeWork: Boolean) =
    nativeWork || (loaded && webResult != "false")

internal enum class BackDestination { FULLSCREEN, QR, SETUP, OVERLAY, HISTORY, SYSTEM }

internal fun backDestination(
    fullscreen: Boolean, qr: Boolean, setup: Boolean, hasServer: Boolean,
    overlay: Boolean, history: Boolean,
) = when {
    fullscreen -> BackDestination.FULLSCREEN
    qr -> BackDestination.QR
    setup -> if (hasServer) BackDestination.SETUP else BackDestination.SYSTEM
    overlay -> BackDestination.OVERLAY
    history -> BackDestination.HISTORY
    else -> BackDestination.SYSTEM
}

/** A gesture is only a preview. Never pop a different screen if it changed mid-swipe. */
internal class BackPreview {
    private var start: BackDestination? = null

    fun begin(target: BackDestination) { start = target }
    fun cancel() { start = null }
    fun commit(current: BackDestination): BackDestination? {
        val target = start
        cancel()
        return current.takeIf { target == null || target == current }
    }
}
