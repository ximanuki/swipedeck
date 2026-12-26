package com.ximanuki.swipedeck

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Looper
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import com.sun.net.httpserver.HttpServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowToast
import java.net.InetSocketAddress

/**
 * #542: a save or a share is answered exactly once, also while another app is in front. A share sheet waits
 * for the app, and a tap on the notification does not load the page again while an answer is due or unseen.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class OutOfSightTest {

    private val media = "/api/media/${"a".repeat(32)}"
    private lateinit var server: HttpServer
    private lateinit var url: String
    private lateinit var screen: ActivityController<MainActivity>

    @Before
    fun setUp() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext(media) { ex ->
            val body = "picture".toByteArray()
            ex.responseHeaders.add("Content-Type", "image/png")
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        server.start()
        url = "http://127.0.0.1:${server.address.port}"
        ServerConfigStore(ApplicationProvider.getApplicationContext()).saveUrl(url)
        ShadowToast.reset()
        // FileProvider keeps the folders of the first test that shared; each test has folders of its own.
        (androidx.core.content.FileProvider::class.java.getDeclaredField("sCache")
            .apply { isAccessible = true }.get(null) as MutableMap<*, *>).clear()
        screen =Robolectric.buildActivity(MainActivity::class.java).setup()
        idle()
    }

    @After
    fun tearDown() {
        server.stop(0)
    }

    private inline fun <reified T> field(name: String): T? =
        MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }.get(screen.get()) as T?

    private val bridge get() = field<AndroidMediaBridge>("mediaBridge")!!
    private val page get() = shadowOf(field<WebView>("webView")!!)

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun leave() {
        screen.pause().stop()
        idle()
    }

    private fun comeBack() {
        screen.start().resume()
        idle()
    }

    /** What a tap on the notification or the widget does: the intent comes before the screen is resumed. */
    private fun tapTheNotification() {
        screen.newIntent(Intent(screen.get(), MainActivity::class.java).putExtra(MainActivity.EXTRA_REFRESH_WEBVIEW, true))
        idle()
    }

    private fun answer(id: String, status: String, detail: String) =
        "window.__swipedeckMediaCallback?.(\"$id\",\"$status\",\"$detail\")"

    private fun assertLightweightRefresh() {
        assertEquals(0, page.reloadInvocations)
        assertEquals("window.__swipedeckRefresh?.()", page.lastEvaluatedJavascript)
    }

    private fun nextSheet(): Intent? {
        var started = shadowOf(screen.get()).nextStartedActivity
        while (started != null && started.action != Intent.ACTION_CHOOSER) started = shadowOf(screen.get()).nextStartedActivity
        return started
    }

    /** The file is fetched on the bridge's own thread: run the main thread until it has arrived. */
    private fun awaitTheFile() {
        val executor = AndroidMediaBridge::class.java.getDeclaredField("ioExecutor")
            .apply { isAccessible = true }.get(bridge) as java.util.concurrent.ExecutorService
        idle()
        executor.submit {}.get()
        idle()
    }

    @Test
    fun aShareReadyWhileAnotherAppIsInFrontOpensOnTheWayBack() {
        bridge.shareMedia("share1", media, "photo.png", "image/png")
        idle()
        leave()
        awaitTheFile()
        assertNull("no sheet from behind", nextSheet())
        assertNull("and no word that one opened", page.lastEvaluatedJavascript?.takeIf { "share1" in it })

        comeBack()
        assertNotNull(nextSheet())
        assertEquals(answer("share1", "shared", "photo.png"), page.lastEvaluatedJavascript)
        assertNull("once", nextSheet())
        leave()
        comeBack()
        assertNull(nextSheet())
    }

    @Test
    fun twoWaitingSharesOpenOneSheetAtATime() {
        bridge.shareMedia("share1", media, "one.png", "image/png")
        bridge.shareMedia("share2", media, "two.png", "image/png")
        idle()
        leave()
        awaitTheFile()

        comeBack()
        assertNotNull(nextSheet())
        assertEquals(answer("share1", "shared", "one.png"), page.lastEvaluatedJavascript)
        assertNull("the second waits for this sheet to close", nextSheet())

        leave()
        comeBack()
        assertNotNull(nextSheet())
        assertEquals(answer("share2", "shared", "two.png"), page.lastEvaluatedJavascript)
    }

    @Test
    fun aShareWhileInFrontOpensAtOnce() {
        bridge.shareMedia("share1", media, "photo.png", "image/png")
        awaitTheFile()
        assertNotNull(nextSheet())
        assertEquals(answer("share1", "shared", "photo.png"), page.lastEvaluatedJavascript)
    }

    @Test
    fun theNotificationDoesNotReloadThePageWhileAnAnswerIsDue() {
        bridge.saveMedia("save1", media, "photo.png", "image/png")
        idle()
        assertEquals(Intent.ACTION_CREATE_DOCUMENT, shadowOf(screen.get()).nextStartedActivityForResult.intent.action)
        screen.pause()
        tapTheNotification()
        screen.resume()
        assertTrue(page.lastEvaluatedJavascript?.contains("__swipedeckRefresh") != true)
        assertEquals("a save that waits for its picker", 0, page.reloadInvocations)

        bridge.onCreateDocumentResult(Activity.RESULT_CANCELED, null)
        idle()
        tapTheNotification()
        assertLightweightRefresh()
    }

    @Test
    fun theNotificationDoesNotReloadThePageWithAResultNotSeenYet() {
        bridge.saveMedia("save1", media, "photo.png", "image/png")
        idle()
        leave()
        bridge.onCreateDocumentResult(Activity.RESULT_OK, Uri.parse("file:///not-a-document"))
        idle()
        assertEquals(answer("save1", "error", "invalid-target-uri"), page.lastEvaluatedJavascript)

        screen.start()
        tapTheNotification()
        screen.resume()
        idle()
        assertTrue(page.lastEvaluatedJavascript?.contains("__swipedeckRefresh") != true)
        assertEquals("the page has not been shown since the result", 0, page.reloadInvocations)

        leave()
        screen.start()
        tapTheNotification()
        screen.resume()
        assertLightweightRefresh()
    }

    @Test
    fun theNotificationRefreshesInPlaceWhenNothingIsUnderWay() {
        leave()
        screen.start()
        tapTheNotification()
        screen.resume()
        assertLightweightRefresh()
    }

    @Test
    fun aCancelledPickerLeavesNothingToKeep() {
        bridge.saveMedia("save1", media, "photo.png", "image/png")
        idle()
        leave()
        bridge.onCreateDocumentResult(Activity.RESULT_CANCELED, null)
        idle()
        screen.start()
        tapTheNotification()
        screen.resume()
        assertLightweightRefresh()
    }

    @Test
    fun aChatFilesSaveThatEndsOutOfSightIsToldOnTheWayBack() {
        bridge.handleDownloadListener("$url$media", null, "image/png")
        idle()
        leave()
        bridge.onCreateDocumentResult(Activity.RESULT_OK, Uri.parse("file:///not-a-document"))
        idle()
        assertEquals(0, ShadowToast.shownToastCount())

        comeBack()
        assertEquals(1, ShadowToast.shownToastCount())
        assertTrue(ShadowToast.getTextOfLatestToast().isNotBlank())
        leave()
        comeBack()
        assertEquals("once", 1, ShadowToast.shownToastCount())
    }
}
