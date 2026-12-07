package com.ximanuki.swipedeck

import java.net.URI
import java.util.Locale

enum class ValidationError {
    EMPTY,
    CONTROL_OR_WHITESPACE,
    UNSUPPORTED_SCHEME,
    USERINFO_FORBIDDEN,
    INVALID_HOST,
    INVALID_PORT,
    CLEARTEXT_PUBLIC_HOST,
    MALFORMED,
}

sealed class ServerUrlResult {
    data class Valid(val normalizedUrl: String, val origin: Origin) : ServerUrlResult()
    data class Invalid(val error: ValidationError, val message: String) : ServerUrlResult()
}

/**
 * Strictly validates a SWIPEDECK server URL.
 *
 * - Allows valid `https://` URLs (without userinfo).
 * - Allows cleartext `http://` ONLY for loopback (`localhost`, `127.0.0.0/8`, `[::1]`),
 *   RFC1918 private LAN (`10.0.0.0/8`, `192.168.0.0/16`, `172.16.0.0/12`),
 *   or Tailscale CGNAT (`100.64.0.0/10`).
 * - Rejects public `http://`, dangerous schemes (`javascript:`, `file:`, `content:`, `data:`),
 *   embedded credentials (`user:pass@`), backslashes, queries/fragments, whitespace, and control chars.
 */
object ServerUrlValidator {

    private val hostLabelRegex = Regex("^[A-Za-z0-9-]+$")
    private val ipv6CharsRegex = Regex("^[0-9A-Fa-f:.]+$")

    fun validate(rawInput: String): ServerUrlResult {
        if (rawInput.isEmpty()) {
            return ServerUrlResult.Invalid(
                ValidationError.EMPTY,
                "サーバー URL を入力してください / Enter a server URL",
            )
        }
        if (hasWhitespaceOrControl(rawInput)) {
            return ServerUrlResult.Invalid(
                ValidationError.CONTROL_OR_WHITESPACE,
                "URL に空白や制御文字は使えません / URL must not contain whitespace or control characters",
            )
        }
        if ('\\' in rawInput) {
            return ServerUrlResult.Invalid(
                ValidationError.MALFORMED,
                "不正な URL 形式です / Invalid URL syntax",
            )
        }

        val schemeSep = rawInput.indexOf("://")
        val schemePrefix = rawInput.substringBefore(':').lowercase(Locale.ROOT)
        if (schemeSep <= 0) {
            return if (rawInput.contains(':') && schemePrefix != "http" && schemePrefix != "https") {
                ServerUrlResult.Invalid(
                    ValidationError.UNSUPPORTED_SCHEME,
                    "https://（またはローカル LAN の http://）のみ対応 / Only https:// or private http:// is supported",
                )
            } else {
                ServerUrlResult.Invalid(
                    ValidationError.MALFORMED,
                    "https:// で始まる URL を入力してください / URL must start with https://",
                )
            }
        }

        val uri = try {
            URI(rawInput)
        } catch (_: Exception) {
            return ServerUrlResult.Invalid(
                ValidationError.MALFORMED,
                "URL を解析できません / Could not parse URL",
            )
        }

        val scheme = uri.scheme?.lowercase(Locale.ROOT)
        if (scheme != "https" && scheme != "http") {
            return ServerUrlResult.Invalid(
                ValidationError.UNSUPPORTED_SCHEME,
                "https://（またはローカル LAN の http://）のみ対応 / Only https:// or private http:// is supported",
            )
        }

        val rawAuthority = uri.rawAuthority
        if (rawAuthority.isNullOrEmpty()) {
            return ServerUrlResult.Invalid(
                ValidationError.INVALID_HOST,
                "ホスト名が空です / Hostname is required",
            )
        }
        if (uri.rawUserInfo != null || '@' in rawAuthority) {
            return ServerUrlResult.Invalid(
                ValidationError.USERINFO_FORBIDDEN,
                "URL に認証情報（user:pass@）は含められません / Embedded credentials are not allowed",
            )
        }

        if (uri.rawQuery != null || uri.rawFragment != null) {
            return ServerUrlResult.Invalid(
                ValidationError.MALFORMED,
                "クエリやフラグメントなしのベース URL を指定してください / Enter the base URL without query or fragment",
            )
        }

        val parsedAuthority = parseAuthority(rawAuthority)
            ?: return ServerUrlResult.Invalid(
                ValidationError.INVALID_HOST,
                "ホスト名またはポート番号が不正です / Invalid host or port",
            )

        val (host, explicitPort) = parsedAuthority
        if (explicitPort != null && (explicitPort < 1 || explicitPort > 65535)) {
            return ServerUrlResult.Invalid(
                ValidationError.INVALID_PORT,
                "ポート番号は 1〜65535 の範囲で指定してください / Port must be between 1 and 65535",
            )
        }

        if (!isValidHost(host)) {
            return ServerUrlResult.Invalid(
                ValidationError.INVALID_HOST,
                "ホスト名が不正です / Invalid host",
            )
        }

        if (scheme == "http" && !isAllowedCleartextHost(host)) {
            return ServerUrlResult.Invalid(
                ValidationError.CLEARTEXT_PUBLIC_HOST,
                "http:// は localhost・LAN・Tailscale (100.64.0.0/10) のみ許可されます / Cleartext http:// is allowed only for loopback, LAN, or Tailscale CGNAT",
            )
        }

        val defaultPort = if (scheme == "https") 443 else 80
        val effectivePort = explicitPort ?: defaultPort
        val normalizedHost = host.lowercase(Locale.ROOT)
        val rawPath = uri.rawPath.orEmpty().trimEnd('/')
        val portSuffix = if (explicitPort != null && explicitPort != defaultPort) ":$explicitPort" else ""
        val normalizedUrl = "$scheme://$normalizedHost$portSuffix$rawPath"
        val origin = Origin(scheme = scheme, host = normalizedHost, port = effectivePort)

        return ServerUrlResult.Valid(normalizedUrl = normalizedUrl, origin = origin)
    }

    internal fun hasWhitespaceOrControl(value: String): Boolean {
        for (ch in value) {
            if (ch.isWhitespace() || ch.code < 0x20 || ch.code == 0x7F) return true
        }
        return false
    }

    internal fun parseAuthority(rawAuthority: String): Pair<String, Int?>? {
        if (rawAuthority.startsWith("[")) {
            val closeIdx = rawAuthority.indexOf(']')
            if (closeIdx <= 1) return null
            val host = rawAuthority.substring(0, closeIdx + 1)
            val rest = rawAuthority.substring(closeIdx + 1)
            if (rest.isEmpty()) return host to null
            if (!rest.startsWith(":")) return null
            val portStr = rest.substring(1)
            if (portStr.isEmpty() || !portStr.all { it in '0'..'9' }) return null
            val port = portStr.toIntOrNull() ?: return null
            return host to port
        }

        val colonIdx = rawAuthority.indexOf(':')
        if (colonIdx == -1) return rawAuthority to null
        if (rawAuthority.indexOf(':', colonIdx + 1) != -1) return null
        val host = rawAuthority.substring(0, colonIdx)
        val portStr = rawAuthority.substring(colonIdx + 1)
        if (host.isEmpty() || portStr.isEmpty() || !portStr.all { it in '0'..'9' }) return null
        val port = portStr.toIntOrNull() ?: return null
        return host to port
    }

    internal fun isValidHost(host: String): Boolean {
        if (host.isEmpty() || host.length > 253) return false
        if (host.startsWith("[") && host.endsWith("]")) {
            val inner = host.substring(1, host.length - 1)
            return inner.contains(':') && ipv6CharsRegex.matches(inner)
        }
        if (host.all { it in '0'..'9' }) {
            // Reject integer-encoded IPv4 obfuscation (e.g., 2130706433).
            return false
        }
        if (host.all { it in '0'..'9' || it == '.' }) {
            return parseStrictIpv4(host) != null
        }
        if (host.startsWith(".") || host.endsWith(".")) return false
        val labels = host.split('.')
        if (labels.any { it.isEmpty() || it.length > 63 }) return false
        return labels.all { label ->
            !label.startsWith("-") && !label.endsWith("-") && hostLabelRegex.matches(label)
        }
    }

    internal fun isAllowedCleartextHost(rawHost: String): Boolean {
        val host = rawHost.lowercase(Locale.ROOT)
        if (host == "localhost") return true
        if (host == "[::1]" || host == "[0:0:0:0:0:0:0:1]") return true

        val ipv4 = parseStrictIpv4(host) ?: return false
        val a = ipv4[0]
        val b = ipv4[1]
        return when {
            a == 127 -> true // Loopback 127.0.0.0/8
            a == 10 -> true // RFC1918 10.0.0.0/8
            a == 192 && b == 168 -> true // RFC1918 192.168.0.0/16
            a == 172 && b in 16..31 -> true // RFC1918 172.16.0.0/12
            a == 100 && b in 64..127 -> true // Tailscale CGNAT 100.64.0.0/10
            else -> false
        }
    }

    internal fun parseStrictIpv4(host: String): IntArray? {
        val parts = host.split('.')
        if (parts.size != 4) return null
        val octets = IntArray(4)
        for (i in 0 until 4) {
            val part = parts[i]
            if (part.isEmpty() || part.length > 3) return null
            if (part.length > 1 && part[0] == '0') return null // Reject octal/leading-zero tricks
            if (!part.all { it in '0'..'9' }) return null
            val num = part.toIntOrNull() ?: return null
            if (num !in 0..255) return null
            octets[i] = num
        }
        return octets
    }
}
