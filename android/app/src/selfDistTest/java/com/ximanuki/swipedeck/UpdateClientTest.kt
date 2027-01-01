package com.ximanuki.swipedeck

import android.webkit.CookieManager
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.net.URL
import java.security.cert.Certificate
import javax.net.ssl.HttpsURLConnection

// The manager tests share this response and need a release newer than the installed app.
private val offeredCode = BuildConfig.VERSION_CODE + 1L

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class UpdateClientTest {
    private val guard = UpdateUrlGuard.from("https://deck.test:9443")!!

    internal open class Response(url: URL, private val status: Int) : HttpsURLConnection(url) {
        var closed = false
        override fun connect() = Unit
        override fun disconnect() { closed = true }
        override fun usingProxy() = false
        override fun getCipherSuite() = "test"
        override fun getLocalCertificates(): Array<Certificate>? = null
        override fun getServerCertificates(): Array<Certificate> = emptyArray()
        override fun getResponseCode() = status
        override fun getHeaderField(name: String) =
            if (name == "Set-Cookie") "swipedeck_session=fresh; Path=/api/; Secure; HttpOnly" else null
        override fun getContentType() = "application/json"
        override fun getInputStream(): java.io.InputStream = """
            {"applicationId":"com.ximanuki.swipedeck","versionCode":$offeredCode,"versionName":"0.7","releaseNotes":"",
             "apkUrl":"/api/android/apk/$offeredCode","sizeBytes":8,"sha256":"${"a".repeat(64)}"}
        """.byteInputStream()
    }

    @Test fun sessionIsRefreshedOnceWithoutNavigating() {
        val cookies = CookieManager.getInstance()
        cookies.setCookie(guard.release.toString(), "other=value; Path=/")
        cookies.setCookie(guard.release.toString(), "swipedeck_session=old; Path=/api/")
        val calls = mutableListOf<Response>()
        val client = UpdateClient(guard) { url ->
            Response(url, if (calls.isEmpty()) 401 else 200).also { calls += it }
        }
        assertEquals(offeredCode, runBlocking { client.release() }.code)
        assertEquals(listOf("/api/android/release", "/", "/api/android/release"), calls.map { it.url.path })
        assertEquals(listOf("swipedeck_session=old", null, "swipedeck_session=fresh"), calls.map { it.getRequestProperty("Cookie") })
        assertTrue(calls.all { it.closed && !it.instanceFollowRedirects && it.getRequestProperty("Accept-Encoding") == "identity" })
    }

    @Test fun repeatedUnauthorizedAndRedirectsStop() {
        for (code in listOf(401, 301, 302, 307, 308, 404)) {
            val calls = mutableListOf<Response>()
            val client = UpdateClient(guard) { url ->
                Response(url, if (url.path == "/") 200 else code).also { calls += it }
            }
            val failure = assertThrows(UpdateClient.Status::class.java) { runBlocking { client.release() } }
            assertEquals(code, failure.code)
            assertEquals(if (code == 401) 3 else 1, calls.size)
            assertTrue(calls.all { it.closed && !it.instanceFollowRedirects })
        }
    }
}
