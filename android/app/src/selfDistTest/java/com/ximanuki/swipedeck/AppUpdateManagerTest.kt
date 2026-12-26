package com.ximanuki.swipedeck

import android.app.AlertDialog
import android.os.Looper
import android.webkit.ValueCallback
import android.webkit.WebView
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowAlertDialog
import java.io.IOException
import java.io.InputStream
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AppUpdateManagerTest {
    private fun until(done: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (!done()) {
            check(System.nanoTime() < deadline) { "Timed out awaiting update state" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
    }

    private fun withManager(open: (URL) -> HttpsURLConnection, test: (AppUpdateManager, MainActivity) -> Unit) {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        val activity = controller.get()
        val fixture = InstallerFixture(activity)
        fixture.addSystemInstaller()
        val view = object : WebView(activity) {
            override fun evaluateJavascript(script: String, resultCallback: ValueCallback<String>?) {
                resultCallback?.onReceiveValue("false")
            }
        }
        val guard = UpdateUrlGuard.from("https://deck.test")!!
        val manager = AppUpdateManager(activity, view, guard, { true }, { true },
            fixture.installer, UpdateClient(guard, open))
        try {
            manager.check(true)
            until { manager.phase != "checking" }
            assertEquals("available", manager.phase)
            test(manager, activity)
        } finally {
            manager.close()
            view.destroy()
            controller.pause().stop().destroy()
        }
    }

    @Test fun transientCheckCanRetryButWithdrawalRemovesOffer() {
        var code = 200
        withManager({ url ->
            if (code == 0) throw IOException("offline")
            UpdateClientTest.Response(url, code)
        }) { manager, _ ->
            for (status in listOf(503, 0, 200, 404)) {
                code = status
                manager.check(true)
                until { manager.phase != "checking" || manager.release == null }
                assertEquals(status == 404, manager.release == null)
                if (status != 404) assertEquals(if (status == 200) "available" else "failed", manager.phase)
            }
        }
    }

    @Test fun cancelWhileReadIsBlockedCleansFileAndRestoresOffer() {
        val reading = CountDownLatch(1)
        val disconnected = CountDownLatch(1)
        withManager({ url ->
            if (url.path.endsWith("/release")) UpdateClientTest.Response(url, 200)
            else object : UpdateClientTest.Response(url, 200) {
                override fun getContentType() = APK_MIME
                override fun getContentLengthLong() = 8L
                override fun disconnect() = disconnected.countDown()
                override fun getInputStream() = object : InputStream() {
                    override fun read(): Int {
                        reading.countDown()
                        check(disconnected.await(5, TimeUnit.SECONDS))
                        throw IOException("socket closed")
                    }
                }
            }
        }) { manager, activity ->
            fun accept(action: String, label: String) {
                manager.confirm(action)
                val button = ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_POSITIVE)
                assertTrue(button.text.toString().equals(label, ignoreCase = true))
                button.performClick()
                shadowOf(Looper.getMainLooper()).idle()
            }
            ServerConfigStore(activity).saveLanguage("en")
            accept("confirm", "Update")
            until { reading.count == 0L }
            ServerConfigStore(activity).saveLanguage("ja")
            accept("confirmCancel", "中止")
            until { manager.phase != "downloading" }
            assertEquals("available", manager.phase)
            assertEquals(0L, disconnected.count)
            assertTrue(UpdateDistribution.staging(activity).listFiles().isNullOrEmpty())
        }
    }
}
