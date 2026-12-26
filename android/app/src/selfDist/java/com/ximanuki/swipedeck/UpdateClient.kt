package com.ximanuki.swipedeck

import android.webkit.CookieManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.net.URL
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.HttpsURLConnection
import kotlin.coroutines.coroutineContext

/** One in-flight operation per WebView. The page never sees the API cookie. */
internal class UpdateClient(
    private val guard: UpdateUrlGuard,
    private val open: (URL) -> HttpsURLConnection = { it.openConnection() as HttpsURLConnection },
) {
    private val active = AtomicReference<HttpsURLConnection?>()
    private val cookies = CookieManager.getInstance()

    fun abort() {
        val connection = active.getAndSet(null) ?: return
        Dispatchers.IO.dispatch(kotlin.coroutines.EmptyCoroutineContext) { connection.disconnect() }
    }

    private suspend fun <T> get(url: URL, read: (HttpsURLConnection) -> T): T {
        require(guard.accepts(url.toString()))
        val root = url.path == "/"
        for (attempt in 0..1) {
            coroutineContext.ensureActive()
            val http = open(url)
            active.set(http)
            try {
                require(http.url.toString() == url.toString() && guard.accepts(http.url.toString()))
                http.connectTimeout = 10_000
                http.readTimeout = 30_000
                http.useCaches = false
                http.instanceFollowRedirects = false
                http.setRequestProperty("Accept-Encoding", "identity")
                if (!root) {
                    require(guard.accepts(http.url.toString()))
                    UpdateUrlGuard.session(cookies.getCookie(url.toString()))?.let {
                        http.setRequestProperty("Cookie", it)
                    }
                }
                coroutineContext.ensureActive()
                val status = http.responseCode
                if (status == 200) {
                    require(http.contentEncoding == null || http.contentEncoding.equals("identity", true))
                    return read(http)
                }
                if (status != 401 || root || attempt != 0) throw Status(status)
            } finally {
                active.compareAndSet(http, null)
                http.disconnect()
            }
            // Reacquire the normal index cookie without navigating or replacing an open draft.
            val index = URL(guard.origin + "/")
            get(index) { response ->
                val session = requireNotNull(UpdateUrlGuard.session(response.getHeaderField("Set-Cookie")))
                cookies.setCookie(index.toString(), "$session; Secure; HttpOnly; SameSite=Strict; Path=/api/")
            }
        }
        error("Session unavailable")
    }

    class Status(val code: Int) : Exception()

    suspend fun release(): Release = withContext(Dispatchers.IO) {
        get(guard.release) { http ->
            require(http.contentType?.substringBefore(';') == "application/json")
            val raw = http.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            ApkVerifier.metadata(JSONObject(raw), guard)
        }
    }

    suspend fun download(release: Release, temp: File, progress: (Int) -> Unit) = withContext(Dispatchers.IO) {
        require(temp.usableSpace >= release.size)
        val context = coroutineContext
        get(guard.apk(release.code, release.path)) { http ->
            require(http.contentLengthLong == release.size && http.contentType == APK_MIME)
            var reported = -1
            http.inputStream.use { input ->
                temp.outputStream().use { out ->
                    ApkVerifier.copyVerified(input, out, release) { bytes ->
                        context.ensureActive()
                        val percent = (100.0 * bytes / release.size).toInt()
                        if (percent != reported) {
                            reported = percent
                            progress(percent)
                        }
                    }
                }
            }
        }
    }
}
