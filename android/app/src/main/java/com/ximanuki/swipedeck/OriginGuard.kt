package com.ximanuki.swipedeck

import java.util.Locale

data class Origin(
    val scheme: String,
    val host: String,
    val port: Int,
)

enum class NavigationDecision {
    ALLOW_IN_WEBVIEW,
    OPEN_EXTERNAL,
    BLOCK,
}

/**
 * Strict origin comparison and WebView navigation policy.
 *
 * Ensures privileged `@JavascriptInterface` bridges execute ONLY when the active
 * WebView document's exact `(scheme, host, effectivePort)` matches the configured SWIPEDECK server,
 * and blocks dangerous top-level schemes (`javascript:`, `file:`, `content:`, `data:`, etc.).
 */
object OriginGuard {

    private val dangerousSchemes = setOf(
        "javascript",
        "file",
        "content",
        "data",
        "blob",
        "vbscript",
        "intent",
        "about",
    )

    fun parseOrigin(rawUrl: String?): Origin? {
        if (rawUrl.isNullOrEmpty()) return null
        if (ServerUrlValidator.hasWhitespaceOrControl(rawUrl)) return null

        val schemeSep = rawUrl.indexOf("://")
        if (schemeSep <= 0) return null

        val scheme = rawUrl.substring(0, schemeSep).lowercase(Locale.ROOT)
        if (scheme != "http" && scheme != "https") return null

        val authorityStart = schemeSep + 3
        var authorityEnd = rawUrl.length
        for (i in authorityStart until rawUrl.length) {
            val ch = rawUrl[i]
            if (ch == '/' || ch == '?' || ch == '#') {
                authorityEnd = i
                break
            }
        }

        val rawAuthority = rawUrl.substring(authorityStart, authorityEnd)
        if (rawAuthority.isEmpty()) return null
        if ('@' in rawAuthority || '\\' in rawAuthority) return null

        val (host, explicitPort) = ServerUrlValidator.parseAuthority(rawAuthority) ?: return null
        if (!ServerUrlValidator.isValidHost(host)) return null
        if (explicitPort != null && (explicitPort < 1 || explicitPort > 65535)) return null

        val effectivePort = explicitPort ?: if (scheme == "https") 443 else 80
        return Origin(
            scheme = scheme,
            host = host.lowercase(Locale.ROOT),
            port = effectivePort,
        )
    }

    fun isSameOrigin(candidateUrl: String?, configuredServerUrl: String?): Boolean {
        val candidate = parseOrigin(candidateUrl) ?: return false
        val configured = parseOrigin(configuredServerUrl) ?: return false
        return candidate == configured
    }

    fun isDangerousScheme(rawUrl: String?): Boolean {
        if (rawUrl.isNullOrBlank()) return true
        val trimmed = rawUrl.trim()
        val colonIdx = trimmed.indexOf(':')
        if (colonIdx <= 0) return true
        val scheme = trimmed.substring(0, colonIdx).lowercase(Locale.ROOT)
        return scheme in dangerousSchemes || (scheme != "http" && scheme != "https")
    }

    fun isAllowedExternalUrl(rawUrl: String?): Boolean {
        if (isDangerousScheme(rawUrl)) return false
        return parseOrigin(rawUrl) != null
    }

    fun decideNavigation(targetUrl: String?, configuredServerUrl: String?): NavigationDecision {
        if (targetUrl.isNullOrEmpty() || isDangerousScheme(targetUrl)) {
            return NavigationDecision.BLOCK
        }
        val targetOrigin = parseOrigin(targetUrl) ?: return NavigationDecision.BLOCK
        val configuredOrigin = parseOrigin(configuredServerUrl)
        if (configuredOrigin != null && targetOrigin == configuredOrigin) {
            return NavigationDecision.ALLOW_IN_WEBVIEW
        }
        return NavigationDecision.OPEN_EXTERNAL
    }
}
