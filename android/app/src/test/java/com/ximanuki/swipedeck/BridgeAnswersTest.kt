package com.ximanuki.swipedeck

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.webkit.WebView
import com.sun.net.httpserver.HttpServer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.net.InetSocketAddress
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit

/** #542: the page always hears back from the app, and the app tells its version only to its own server. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BridgeAnswersTest {

    private val hexId = "0123456789abcdef0123456789abcdef"
    private lateinit var activity: Activity
    private lateinit var webView: WebView
    private lateinit var server: HttpServer
    private lateinit var origin: String
    private var configured: String? = null
    private val launched = mutableListOf<Intent>()
    private val shared = mutableListOf<Intent>()
    private val feedback = mutableListOf<Pair<String?, String>>()

    /** Runs tasks at once on the calling thread, or refuses them. */
    private class DirectExecutor(private val refuse: Boolean = false) : AbstractExecutorService() {
        override fun execute(command: Runnable) {
            if (refuse) throw RejectedExecutionException()
            command.run()
        }
        override fun shutdown() = Unit
        override fun shutdownNow(): MutableList<Runnable> = mutableListOf()
        override fun isShutdown() = false
        override fun isTerminated() = false
        override fun awaitTermination(timeout: Long, unit: TimeUnit) = true
    }

    @Before
    fun setUp() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/media/$hexId") { ex ->
            val body = "new".toByteArray()
            ex.responseHeaders.add("Content-Type", "image/png")
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        server.start()
        origin = "http://127.0.0.1:${server.address.port}"
        configured = origin
        activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        webView = WebView(activity)
        webView.loadUrl("$origin/")
    }

    @After
    fun tearDown() {
        server.stop(0)
        webView.destroy()
    }

    private fun bridge(executor: DirectExecutor = DirectExecutor(), pickerOpens: Boolean = true) = AndroidMediaBridge(
        context = activity,
        webViewProvider = { webView },
        configuredServerUrlProvider = { configured },
        onLaunchCreateDocument = { launched += it; pickerOpens },
        onLaunchShareChooser = { shared += it; true },
        onDownloadListenerFeedback = { name, code -> feedback += name to code },
        cookieProvider = { null },
        ioExecutor = executor,
    )

    private fun lastAnswer(): String? = shadowOf(webView).lastEvaluatedJavascript

    private fun answer(id: String, status: String, detail: String) =
        "window.__swipedeckMediaCallback?.(\"$id\",\"$status\",\"$detail\")"

    @Test
    fun requestsFromAnotherOriginDoNothingAndStillGetAFixedAnswer() {
        webView.loadUrl("https://evil.example/")
        val media = bridge()

        media.saveMedia("req1", "/api/media/$hexId", "secret-name.png", "image/png")
        assertEquals(answer("req1", "error", "origin-mismatch"), lastAnswer())

        media.shareMedia("req2", "/api/media/$hexId", "secret-name.png", "image/png")
        assertEquals(answer("req2", "error", "origin-mismatch"), lastAnswer())

        configured = null
        media.saveMedia("req3", "/api/media/$hexId", "secret-name.png", "image/png")
        assertEquals(answer("req3", "error", "origin-mismatch"), lastAnswer())

        assertTrue("no picker and no share sheet", launched.isEmpty() && shared.isEmpty())
    }

    @Test
    fun aResultForAnotherOriginNeverCarriesTheFileName() {
        val media = bridge()
        webView.loadUrl("https://evil.example/")
        media.deliverCallback("req1", AndroidMediaBridge.STATUS_SAVED, "secret-name.png")
        assertEquals(answer("req1", "error", "origin-mismatch"), lastAnswer())
    }

    @Test
    fun pageThatMovedAwayWhileThePickerWasOpenHearsAnErrorNotACancel() {
        val media = bridge()
        media.saveMedia("req1", "/api/media/$hexId", "a.png", "image/png")
        assertEquals(1, launched.size)
        assertNull("nothing is reported while the user chooses a folder", lastAnswer())

        webView.loadUrl("https://evil.example/")
        media.onCreateDocumentResult(Activity.RESULT_OK, Uri.parse("content://docs/1"))
        assertEquals(answer("req1", "error", "origin-mismatch"), lastAnswer())
    }

    @Test
    fun refusedPickerRefusedTaskAndBadUrlsAreAnswered() {
        bridge(pickerOpens = false).saveMedia("req1", "/api/media/$hexId", "a.png", "image/png")
        assertEquals(answer("req1", "error", "picker-unavailable"), lastAnswer())

        bridge(DirectExecutor(refuse = true)).shareMedia("req2", "/api/media/$hexId", "a.png", "image/png")
        assertEquals(answer("req2", "error", "executor-failed"), lastAnswer())

        bridge().saveMedia("req3", "/api/queue", "a.png", "image/png")
        assertEquals(answer("req3", "error", "invalid-url"), lastAnswer())
    }

    @Test
    fun downloadLinksReportEveryRefusal() {
        val media = bridge()
        media.handleDownloadListener("blob:$origin/uuid", null, "image/png")
        assertEquals(null to "invalid-url", feedback.last())

        webView.loadUrl("https://evil.example/")
        media.handleDownloadListener("/api/media/$hexId", null, "image/png")
        assertEquals(null to "origin-mismatch", feedback.last())
        assertTrue(launched.isEmpty())
    }

    @Test
    fun savesThroughProvidersThatRefuseTruncateMode() {
        val target = Uri.parse("content://docs/1")
        val written = ByteArrayOutputStream()
        shadowOf(activity.contentResolver).registerOutputStreamSupplier(target) { written }
        shadowOf(activity.contentResolver).registerInputStreamSupplier(target) { "".byteInputStream() }
        val media = bridge()
        media.saveMedia("req1", "/api/media/$hexId", "a.png", "image/png")
        media.onCreateDocumentResult(Activity.RESULT_OK, target)
        assertEquals("new", written.toString())
        assertEquals(answer("req1", "saved", "a.png"), lastAnswer())

        // "wt" throws, "w" works: the longer old content must not leave a tail behind.
        val file = File.createTempFile("saf", ".bin").apply { writeText("a much longer old file") }
        val modes = mutableListOf<String>()
        val stream = AndroidMediaBridge.openDestinationStream(
            open = { mode ->
                modes += mode
                if (mode == "wt") throw IllegalArgumentException("Unsupported mode: wt")
                java.io.RandomAccessFile(file, "rw").let { FileOutputStream(it.fd) }
            },
            isEmpty = { false },
        )
        stream.use { it.write("new".toByteArray()) }
        assertEquals(listOf("wt", "w"), modes)
        assertArrayEquals("new".toByteArray(), file.readBytes())

        // A provider that answers null for "wt" is asked again too. Its stream is no real file, so it
        // cannot be emptied: fine for a document with nothing in it, refused for any other.
        val onlyW: (String) -> OutputStream? = { if (it == "wt") null else written }
        assertEquals(written, AndroidMediaBridge.openDestinationStream(onlyW) { true })
        val leftovers = runCatching { AndroidMediaBridge.openDestinationStream(onlyW) { false } }.exceptionOrNull()
        assertTrue("got $leftovers", leftovers is IOException)
        val failure = runCatching { AndroidMediaBridge.openDestinationStream({ null }) { true } }.exceptionOrNull()
        assertTrue("got $failure", failure is FileNotFoundException)
    }

    @Test
    fun destinationFailuresAreToldApartFromConnectionFailures() {
        fun fetch(url: String, out: () -> OutputStream) = AndroidMediaBridge.fetchMediaToStream(
            rawUrl = url,
            configuredServerUrl = origin,
            outputStreamProvider = out,
            cookieProvider = { null },
        )
        val full = object : OutputStream() {
            override fun write(b: Int) = throw IOException("No space left on device")
        }
        val failsOnClose = object : ByteArrayOutputStream() {
            override fun close() = throw IOException("Upload failed")
        }
        val url = "$origin/api/media/$hexId"
        assertEquals(FetchMediaResult.Error("destination-error"), fetch(url) { throw SecurityException("denied") })
        assertEquals(FetchMediaResult.Error("no-space"), fetch(url) { full })
        assertEquals(FetchMediaResult.Error("destination-error"), fetch(url) { failsOnClose })
        server.stop(0)
        assertEquals(FetchMediaResult.Error("io-error"), fetch(url) { ByteArrayOutputStream() })
    }

    @Test
    fun everyFailureCodeHasAShortReasonWithoutUrlOrPath() {
        val expected = mapOf(
            "io-error" to "通信エラー", "http-500" to "通信エラー", "http-404" to "ファイルが見つかりません",
            "no-space" to "空き容量が足りません", "restore-failed" to "元のファイルも戻せませんでした",
            "picker-busy" to "もう一度お試しください",
            "destination-error" to "保存先を使えません", "picker-unavailable" to "保存先を使えません",
            "invalid-url" to "対象外のファイル", "redirect-blocked" to "対象外のファイル",
            "too-large" to "ファイルが大きすぎます", "origin-mismatch" to "もう一度お試しください",
        )
        for ((code, text) in expected) {
            assertEquals(code, text, activity.getString(AndroidMediaBridge.failureReasonRes(code)))
        }
    }

    @Test
    fun appVersionIsToldOnlyToTheConfiguredServer() {
        val voice = AndroidVoiceBridge(
            context = activity,
            appVersion = "0.6.1",
            webViewProvider = { webView },
            configuredServerUrlProvider = { configured },
            onLaunchVoiceIntent = {},
            onStopVoice = {},
            onThemeModeChanged = {},
        )
        assertEquals("0.6.1", voice.getAppVersion())
        webView.loadUrl("https://evil.example/")
        assertEquals("", voice.getAppVersion())
        configured = null
        assertEquals("", voice.getAppVersion())
    }

    @Test
    fun appVersionCanBeReadFromTheWebViewsOwnThread() {
        val voice = AndroidVoiceBridge(
            context = activity,
            appVersion = "0.6.1",
            webViewProvider = { webView },
            configuredServerUrlProvider = { configured },
            onLaunchVoiceIntent = {},
            onStopVoice = {},
            onThemeModeChanged = {},
        )
        var seen: String? = null
        val caller = Thread { seen = voice.getAppVersion() }.apply { start() }
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (caller.isAlive && System.nanoTime() < deadline) {
            shadowOf(android.os.Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
        assertEquals("0.6.1", seen)
    }
}
