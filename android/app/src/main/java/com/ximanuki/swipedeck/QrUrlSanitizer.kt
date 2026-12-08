package com.ximanuki.swipedeck

import java.net.URI

enum class QrUrlError {
    EMPTY,
    TOO_LONG,
    PATH_NOT_ALLOWED,
    INVALID_SERVER_URL,
}

sealed class QrUrlResult {
    data class Valid(val canonicalOriginUrl: String, val origin: Origin) : QrUrlResult()
    data class Invalid(val error: QrUrlError, val message: String) : QrUrlResult()
}

/**
 * Strictly sanitizes QR-decoded server URLs.
 *
 * Accepts ONLY canonical origins (`scheme://host[:port]`, with optional single trailing `/`)
 * that pass [ServerUrlValidator]. Rejects non-root paths, query strings, fragments, tokens,
 * embedded credentials (`@`), dangerous schemes (`javascript:`, `file:`, etc.), and public
 * cleartext `http://` hosts.
 */
object QrUrlSanitizer {

    private const val MAX_QR_LENGTH = 512

    fun sanitize(rawQrText: String?): QrUrlResult {
        val trimmed = rawQrText?.trim().orEmpty()
        if (trimmed.isEmpty()) {
            return QrUrlResult.Invalid(
                QrUrlError.EMPTY,
                "QR コードが空です / QR code is empty",
            )
        }
        if (trimmed.length > MAX_QR_LENGTH) {
            return QrUrlResult.Invalid(
                QrUrlError.TOO_LONG,
                "QR コードの URL が長すぎます / QR payload is too long",
            )
        }

        val validated = when (val res = ServerUrlValidator.validate(trimmed)) {
            is ServerUrlResult.Valid -> res
            is ServerUrlResult.Invalid -> {
                return QrUrlResult.Invalid(
                    QrUrlError.INVALID_SERVER_URL,
                    res.message,
                )
            }
        }

        // Enforce origin-only: reject any path segment (including "//", "/login", "/api/...").
        val rawPath = try {
            URI(trimmed).rawPath.orEmpty()
        } catch (_: Exception) {
            return QrUrlResult.Invalid(
                QrUrlError.INVALID_SERVER_URL,
                "URL を解析できません / Could not parse URL",
            )
        }
        if (rawPath.isNotEmpty() && rawPath != "/") {
            return QrUrlResult.Invalid(
                QrUrlError.PATH_NOT_ALLOWED,
                "パスを含まないベース URL の QR コードのみ接続できます / QR must contain only the origin (scheme://host[:port])",
            )
        }

        val origin = validated.origin
        val defaultPort = if (origin.scheme == "https") 443 else 80
        val portSuffix = if (origin.port != defaultPort) ":${origin.port}" else ""
        val canonicalOrigin = "${origin.scheme}://${origin.host}$portSuffix"

        if (validated.normalizedUrl != canonicalOrigin) {
            return QrUrlResult.Invalid(
                QrUrlError.PATH_NOT_ALLOWED,
                "パスを含まないベース URL の QR コードのみ接続できます / QR must contain only the origin (scheme://host[:port])",
            )
        }

        return QrUrlResult.Valid(
            canonicalOriginUrl = canonicalOrigin,
            origin = origin,
        )
    }
}
