package com.ximanuki.swipedeck

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.res.Configuration
import android.view.LayoutInflater
import android.view.View
import android.widget.TextView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Locale
import kotlin.concurrent.thread
import kotlin.math.roundToInt

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BrandDisplayNameTest {
    private val app get() = RuntimeEnvironment.getApplication()

    @Test
    fun defaultAndJapaneseLabelsUseTheDisplayName() {
        assertEquals("SwipeDuck", app.applicationInfo.loadLabel(app.packageManager).toString())
        for (locale in listOf(Locale.US, Locale.JAPAN)) {
            val config = Configuration(app.resources.configuration).apply { setLocale(locale) }
            val context = app.createConfigurationContext(config)
            assertEquals(locale.toString(), "SwipeDuck", context.getString(R.string.app_name))
            assertEquals("SwipeDuck 確認待ち", context.getString(R.string.widget_name))
            assertEquals("SwipeDuck のカードを読み込み中", context.getString(R.string.loading_deck))
        }
    }

    @Test
    fun healthErrorsUseTheDisplayName() {
        fun errorFor(body: String): String {
            ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
                thread(isDaemon = true) {
                    server.accept().use { client ->
                        val request = client.getInputStream().bufferedReader()
                        while (!request.readLine().isNullOrEmpty()) continue
                        val response = "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n$body"
                        client.getOutputStream().write(response.toByteArray())
                    }
                }
                val result = HealthChecker.check("http://127.0.0.1:${server.localPort}")
                return (result as HealthCheckResult.Unhealthy).message
            }
        }
        assertEquals("SwipeDuck の /api/health 応答ではありません / Invalid JSON from /api/health", errorFor("invalid"))
        assertEquals("SwipeDuck サーバーの応答形式と一致しません / Unexpected /api/health payload", errorFor("{}"))
    }

    @Test
    fun liveNotificationAndChannelUseTheDisplayName() {
        val notification = SwipedeckNotifications.buildLiveMonitorNotification(app, "接続中")
        assertEquals("SwipeDuck リアルタイム監視", notification.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        val manager = app.getSystemService(NotificationManager::class.java)!!
        val channel = manager.getNotificationChannel(SwipedeckNotifications.CHANNEL_LIVE_STATUS)
        assertTrue(channel.description.contains("SwipeDuck"))
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    @Config(qualifiers = "420dpi")
    fun widgetNameFitsAtMinimumResizeWidth() {
        val widget = LayoutInflater.from(app).inflate(R.layout.widget_swipedeck, null)
        fun exact(dp: Int) = View.MeasureSpec.makeMeasureSpec(
            (dp * app.resources.displayMetrics.density).roundToInt(), View.MeasureSpec.EXACTLY,
        )
        widget.measure(exact(180), exact(90))
        widget.layout(0, 0, widget.measuredWidth, widget.measuredHeight)
        val header = widget.findViewById<TextView>(R.id.widget_header)
        assertEquals("SwipeDuck", header.text.toString())
        assertEquals(1, header.lineCount)
        assertEquals(0, header.layout.getEllipsisCount(0))

        val card = SummaryCard("1", "demo", "", "確認待ち", "", false, null, 0L)
        val summary = SummaryPayload(true, 1, 0, listOf(card), emptyList(), 0L)
        assertEquals("SwipeDuck で確認", WidgetStateFormatter.format(summary, 0L).subline)
    }

    @Test
    fun stringResourcesAndUiLiteralsUseExactBrandCasing() {
        val brand = Regex("swiped[eu]ck", RegexOption.IGNORE_CASE)
        fun checkBrand(file: File, text: String) {
            brand.findAll(text).forEach { assertEquals(file.path, "SwipeDuck", it.value) }
        }
        File("src/main/res").walkTopDown().filter { it.name == "strings.xml" }.forEach {
            checkBrand(it, it.readText())
        }
        val sources = File("src/main/java/com/ximanuki/swipedeck")
        val literals = Regex("\"([^\"\\n]*)\"")
        val uiFiles = sources.resolve("ui").walkTopDown().filter { it.extension == "kt" }
        for (file in uiFiles + sources.resolve("MainActivity.kt")) {
            for (literal in literals.findAll(file.readText())) {
                val value = literal.groupValues[1]
                // MainActivity also contains intent names and JavaScript callbacks.
                if (value.startsWith("com.ximanuki.swipedeck.") || value.contains("__swipedeck")) continue
                checkBrand(file, value)
            }
        }
    }

    @Test
    fun identifiersRemainCompatibleWithInstalledApps() {
        assertEquals("com.ximanuki.swipedeck", BuildConfig.APPLICATION_ID)
        assertEquals("swipedeck_pending", SwipedeckNotifications.CHANNEL_PENDING)
        assertEquals("swipedeck_urgent", SwipedeckNotifications.CHANNEL_URGENT)
        assertEquals("swipedeck_chat", SwipedeckNotifications.CHANNEL_CHAT)
        assertEquals("swipedeck_live_status", SwipedeckNotifications.CHANNEL_LIVE_STATUS)
        assertEquals("SwipedeckAndroid", AndroidVoiceBridge.JS_INTERFACE_NAME)
        assertEquals("SwipedeckMedia", AndroidMediaBridge.JS_INTERFACE_NAME)
        assertEquals("X-SwipeDeck-Length", AndroidMediaBridge.DOWNLOAD_LENGTH_HEADER)

        val url = "https://demo.example.org"
        app.getSharedPreferences("swipedeck_prefs", Context.MODE_PRIVATE).edit()
            .putString("server_url", url).putString("last_language", "ja").commit()
        assertEquals(url, ServerConfigStore(app).getSavedUrl())
        assertEquals("ja", ServerConfigStore(app).lastLanguage("en"))
        app.getSharedPreferences("swipedeck_notification_prefs", Context.MODE_PRIVATE).edit()
            .putBoolean("notifications_enabled", true).putBoolean("live_monitor_enabled", true)
            .putStringSet("notified_card_ids", setOf("example")).commit()
        val prefs = NotificationPrefsStore(app)
        assertTrue(prefs.isLiveMonitorEnabled())
        assertEquals(setOf("example"), prefs.getNotifiedCardIds())
    }
}
