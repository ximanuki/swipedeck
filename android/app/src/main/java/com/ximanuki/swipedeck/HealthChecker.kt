package com.ximanuki.swipedeck

import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import javax.net.ssl.SSLException

sealed class HealthCheckResult {
    data class Healthy(
        val normalizedUrl: String,
        val version: String?,
        val demoMode: Boolean,
    ) : HealthCheckResult()

    data class Unhealthy(val message: String, val failure: LoadFailure = LoadFailure.ADDRESS) : HealthCheckResult()
}

/**
 * Verifies connectivity to `<serverUrl>/api/health` using built-in `HttpURLConnection`
 * with zero third-party networking dependencies.
 */
object HealthChecker {

    private const val CONNECT_TIMEOUT_MS = 6_000
    private const val READ_TIMEOUT_MS = 6_000
    private const val MAX_BODY_BYTES = 64 * 1024

    fun check(rawInput: String, onConnection: (HttpURLConnection) -> Unit = {}): HealthCheckResult {
        val validated = when (val res = ServerUrlValidator.validate(rawInput.trim())) {
            is ServerUrlResult.Valid -> res
            is ServerUrlResult.Invalid -> return HealthCheckResult.Unhealthy(res.message)
        }

        val healthUrl = "${validated.normalizedUrl}/api/health"
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(healthUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                useCaches = false
                setRequestProperty("Accept", "application/json")
                setRequestProperty("User-Agent", "SWIPEDECK-Android/${BuildConfig.VERSION_NAME}")
            }

            onConnection(conn)
            val code = conn.responseCode
            if (code != HttpURLConnection.HTTP_OK) {
                return HealthCheckResult.Unhealthy(
                    "接続エラー (HTTP $code) / Server returned HTTP $code", LoadFailure.http(code),
                )
            }

            val body = readBounded(conn)
            val json = try {
                JSONObject(body)
            } catch (_: Exception) {
                return HealthCheckResult.Unhealthy(
                    "SWIPEDECK の /api/health 応答ではありません / Invalid JSON from /api/health",
                )
            }

            if (!json.has("ok") && !json.has("version") && !json.has("providers")) {
                return HealthCheckResult.Unhealthy(
                    "SWIPEDECK サーバーの応答形式と一致しません / Unexpected /api/health payload",
                )
            }

            if (json.has("ok") && !json.optBoolean("ok")) {
                return HealthCheckResult.Unhealthy(
                    "サーバーの準備ができていません / Server is not ready", LoadFailure.SERVER,
                )
            }

            val version = json.optString("version", "").takeIf { it.isNotBlank() }
            val demoMode = json.optBoolean("demoMode", false)
            HealthCheckResult.Healthy(
                normalizedUrl = validated.normalizedUrl,
                version = version,
                demoMode = demoMode,
            )
        } catch (e: SSLException) {
            HealthCheckResult.Unhealthy(
                "TLS 証明書の検証に失敗しました (${e.message ?: "SSL error"}) / TLS verification failed", LoadFailure.CERTIFICATE,
            )
        } catch (e: Exception) {
            HealthCheckResult.Unhealthy(
                "サーバーに接続できません (${e.message ?: e.javaClass.simpleName}) / Unable to reach server", LoadFailure.NETWORK,
            )
        } finally {
            conn?.disconnect()
        }
    }

    private fun readBounded(conn: HttpURLConnection): String {
        val stream = BufferedInputStream(conn.inputStream)
        val out = ByteArrayOutputStream()
        val buf = ByteArray(4096)
        var total = 0
        stream.use { input ->
            while (total < MAX_BODY_BYTES) {
                val read = input.read(buf, 0, minOf(buf.size, MAX_BODY_BYTES - total))
                if (read <= 0) break
                out.write(buf, 0, read)
                total += read
            }
        }
        return out.toString(Charsets.UTF_8.name())
    }
}
