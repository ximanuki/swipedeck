package com.ximanuki.swipedeck

import org.json.JSONObject
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest

internal data class Release(
    val code: Long, val name: String, val size: Long, val hash: String, val notes: String, val path: String,
) {
    fun newerThan(installed: Long, build: Long = BuildConfig.VERSION_CODE.toLong()) =
        code > installed && code > build
}

internal object ApkVerifier {
    private val hex = Regex("[0-9a-f]{64}")

    fun metadata(json: JSONObject, guard: UpdateUrlGuard): Release {
        fun number(key: String): Long {
            val value = json.get(key)
            require(value is Int || value is Long)
            return (value as Number).toLong().also { require(it > 0) }
        }
        require(json.get("applicationId") == BuildConfig.APPLICATION_ID)
        val release = Release(number("versionCode"), json.get("versionName") as String,
            number("sizeBytes"), json.get("sha256") as String, json.get("releaseNotes") as String,
            json.get("apkUrl") as String)
        require(release.name.isNotBlank() && release.name.none(Char::isISOControl))
        require(hex.matches(release.hash))
        guard.apk(release.code, release.path)
        return release
    }

    fun checkSigners(installed: List<String>, archive: List<String>, pin: String) {
        require(hex.matches(pin) && installed == listOf(pin) && archive == installed)
    }

    fun digest(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).hex()

    private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

    fun copyVerified(input: InputStream, output: OutputStream, release: Release, progress: (Long) -> Unit) {
        val digest = MessageDigest.getInstance("SHA-256")
        val magic = byteArrayOf(0x50, 0x4b, 3, 4)
        val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
        var count = 0L
        while (true) {
            val n = input.read(buffer)
            if (n == -1) break
            require(n <= release.size - count)
            if (count < magic.size) {
                for (i in 0 until minOf(n, magic.size - count.toInt())) {
                    require(buffer[i] == magic[count.toInt() + i])
                }
            }
            digest.update(buffer, 0, n)
            output.write(buffer, 0, n)
            count += n
            progress(count)
        }
        require(count >= magic.size && count == release.size && digest.digest().hex() == release.hash)
    }
}
