package com.ximanuki.swipedeck

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Looper
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowToast

/**
 * #542: the system may close the screen while the folder picker covers it ("Don't keep activities", or a
 * phone short of memory). The page that asked is gone by the time the picked place comes back.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class InterruptedSaveTest {

    private val url = "http://127.0.0.1:4321"
    private val picked = Uri.parse("content://com.example.documents/document/1")

    @Before
    fun setUp() {
        ServerConfigStore(ApplicationProvider.getApplicationContext()).apply {
            saveUrl(url)
            saveLanguage("ja")
        }
        ShadowToast.reset()
    }

    private inline fun <reified T> MainActivity.field(name: String): T? =
        MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }.get(this) as T?

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    /** Opens the picker, closes the screen under it, and gives its result to the screen that comes back. */
    private fun saveAcrossARestart(resultCode: Int, data: Intent?, beforeRestart: (MainActivity) -> Unit = {}) {
        val first = Robolectric.buildActivity(MainActivity::class.java).setup()
        idle()
        assertNotNull("the page is up", first.get().field<WebView>("webView"))
        first.get().field<AndroidMediaBridge>("mediaBridge")!!
            .saveMedia("media_1", "$url/api/media/${"a".repeat(32)}", "photo.png", "image/png")
        idle()
        val opened = shadowOf(first.get()).nextStartedActivityForResult
        assertEquals(Intent.ACTION_CREATE_DOCUMENT, opened.intent.action)
        beforeRestart(first.get())
        val saved = Bundle()
        first.pause().stop().saveInstanceState(saved).destroy()

        val second = Robolectric.buildActivity(MainActivity::class.java).create(saved).start().restoreInstanceState(saved)
        second.get().activityResultRegistry.dispatchResult(opened.requestCode, resultCode, data)
        second.resume().visible()
        idle()
    }

    @Test
    fun aPlacePickedForAScreenThatIsGoneIsAnsweredOnce() {
        saveAcrossARestart(Activity.RESULT_OK, Intent().setData(picked))
        assertEquals("保存できませんでした。もう一度保存してください。", ShadowToast.getTextOfLatestToast())
        assertEquals(1, ShadowToast.shownToastCount())
    }

    @Test
    fun anEnglishDeckIsAnsweredInEnglish() {
        saveAcrossARestart(Activity.RESULT_OK, Intent().setData(picked)) { screen ->
            val page = shadowOf(screen.field<WebView>("webView"))
            assertEquals("document.documentElement.lang", page.lastEvaluatedJavascript)
            page.lastEvaluatedJavascriptCallback.onReceiveValue("\"en\"")
        }
        assertEquals("Save failed. Please save it again.", ShadowToast.getTextOfLatestToast())
        assertEquals(1, ShadowToast.shownToastCount())
    }

    @Test
    fun cancellingThePickerStaysSilent() {
        saveAcrossARestart(Activity.RESULT_CANCELED, null)
        assertNull(ShadowToast.getLatestToast())
    }
}
