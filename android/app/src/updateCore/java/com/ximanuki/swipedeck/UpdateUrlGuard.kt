package com.ximanuki.swipedeck

import java.net.URI
import java.net.URL

internal class UpdateUrlGuard private constructor(val origin: String) {
    fun accepts(url: String?) = OriginGuard.isSameOrigin(url, origin)

    fun apk(code: Long, path: String): URL {
        require(code > 0 && path == "/api/android/apk/$code")
        return URL(origin + path)
    }

    val release get() = URL("$origin/api/android/release")

    companion object {
        fun from(server: String): UpdateUrlGuard? {
            val valid = ServerUrlValidator.validate(server) as? ServerUrlResult.Valid ?: return null
            val uri = URI(server)
            if (valid.origin.scheme != "https" || uri.rawPath !in listOf("", "/") ||
                uri.rawQuery != null || uri.rawFragment != null || uri.rawUserInfo != null) return null
            val host = uri.host?.lowercase() ?: return null
            val port = if (valid.origin.port == 443) "" else ":${valid.origin.port}"
            return UpdateUrlGuard("https://$host$port")
        }

        fun session(cookies: String?): String? = cookies?.split(';')?.map(String::trim)
            ?.singleOrNull { it.startsWith("swipedeck_session=") }
            ?.takeIf { it.matches(Regex("swipedeck_session=[a-zA-Z0-9_-]+")) }
    }
}
