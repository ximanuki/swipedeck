package com.ximanuki.swipedeck

import android.Manifest
import android.app.Activity
import android.app.Application
import android.os.Looper
import android.provider.Settings
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.WorkManager
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.util.concurrent.TimeUnit

/** Origin validation, threading, permission flow, and bidirectional sync tests for the notification JS bridge. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NotificationBridgeTest {

    private lateinit var app: Application
    private lateinit var activity: Activity
    private lateinit var webView: WebView
    private val origin = "https://deck.example:7443"
    private var configured: String? = origin

    @Before
    fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        if (!WorkManager.isInitialized()) {
            WorkManager.initialize(app, Configuration.Builder().build())
        }
        SwipedeckNotifications.resetTestHooks()
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        webView = WebView(activity)
        webView.loadUrl("$origin/")
    }

    @After
    fun tearDown() {
        SwipedeckNotifications.resetTestHooks()
        webView.destroy()
    }

    @Test
    fun enforcesStrictSameOriginAcrossAllReadWriteAndSeenBridgeMethods() {
        var enabledCalls = 0
        var liveCalls = 0
        var osCalls = 0
        var seenCardCalls = 0
        var seenReplyCalls = 0
        val host = object : NotificationSettingsHost {
            override fun stateJson(): String = """{"enabled":true,"live":false,"permission":"granted","canOpenOsSettings":true}"""
            override fun setNotificationsEnabled(enabled: Boolean) { enabledCalls++ }
            override fun setLiveMonitorEnabled(enabled: Boolean) { liveCalls++ }
            override fun openOsNotificationSettings() { osCalls++ }
            override fun reportSeenCards(json: String) { seenCardCalls++ }
            override fun reportSeenReplies(json: String) { seenReplyCalls++ }
        }
        val bridge = AndroidVoiceBridge(
            context = activity,
            appVersion = "0.6.1",
            webViewProvider = { webView },
            configuredServerUrlProvider = { configured },
            onLaunchVoiceIntent = {},
            onStopVoice = {},
            onThemeModeChanged = {},
            notificationSettings = host,
        )

        // Same origin succeeds.
        assertTrue(bridge.getNotificationState().contains("\"enabled\":true"))
        bridge.setNotificationsEnabled(true)
        bridge.setLiveMonitorEnabled(true)
        bridge.openOsNotificationSettings()
        bridge.reportSeenCards("""{"ids":["inbox:1"],"complete":true}""")
        bridge.reportSeenReplies("""{"serverSeq":1,"channels":{}}""")
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(1, enabledCalls)
        assertEquals(1, liveCalls)
        assertEquals(1, osCalls)
        assertEquals(1, seenCardCalls)
        assertEquals(1, seenReplyCalls)

        // Cross-origin, subdomain spoofing, and null server URL are strictly rejected.
        for (badUrl in listOf("https://evil.example/", "https://deck.example.evil.com:7443/", "http://deck.example:7443/")) {
            webView.loadUrl(badUrl)
            assertEquals(badUrl, "", bridge.getNotificationState())
            bridge.setNotificationsEnabled(false)
            bridge.setLiveMonitorEnabled(false)
            bridge.openOsNotificationSettings()
            bridge.reportSeenCards("""{"ids":["inbox:2"],"complete":true}""")
            bridge.reportSeenReplies("""{"serverSeq":2,"channels":{}}""")
            shadowOf(Looper.getMainLooper()).idle()
        }
        webView.loadUrl("$origin/")
        configured = null
        assertEquals("", bridge.getNotificationState())
        bridge.setNotificationsEnabled(false)
        shadowOf(Looper.getMainLooper()).idle()

        assertEquals(1, enabledCalls)
        assertEquals(1, liveCalls)
        assertEquals(1, osCalls)
        assertEquals(1, seenCardCalls)
        assertEquals(1, seenReplyCalls)
    }

    @Test
    fun readsNotificationStateFromBackgroundBridgeThreadAndReturnsEmptyOnTimeout() {
        val bridge = AndroidVoiceBridge(
            context = activity,
            appVersion = "0.6.1",
            webViewProvider = { webView },
            configuredServerUrlProvider = { origin },
            onLaunchVoiceIntent = {},
            onStopVoice = {},
            onThemeModeChanged = {},
            notificationSettings = object : NotificationSettingsHost {
                override fun stateJson(): String = """{"enabled":false,"live":false,"permission":"granted","canOpenOsSettings":true}"""
                override fun setNotificationsEnabled(enabled: Boolean) = Unit
                override fun setLiveMonitorEnabled(enabled: Boolean) = Unit
            },
        )
        var read: String? = null
        val worker = Thread { read = bridge.getNotificationState() }.apply { start() }
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (worker.isAlive && System.nanoTime() < deadline) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
        assertTrue(read.orEmpty().contains("\"permission\":\"granted\""))

        // When main thread does not drain within timeout, returns "" without throwing.
        var timedOut: String? = null
        val stalledCaller = Thread { timedOut = bridge.getNotificationState() }.apply { start() }
        stalledCaller.join(3_000L)
        assertEquals("", timedOut)
    }

    @Test
    fun mainActivitySyncsBidirectionallyAndHandlesPermanentDenialAndOsSettingsRecovery() {
        ServerConfigStore(app).saveUrl(origin)
        val controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        val main = controller.get()
        val deck = WebView(main).apply { loadUrl("$origin/") }
        main.createDeckWebView(main, origin) { deck }
        deck.loadUrl("$origin/")
        shadowOf(Looper.getMainLooper()).idle()

        // Toggle ON via JS bridge -> updates NotificationPrefsStore and pushes state back to WebView.
        main.voiceBridge.setNotificationsEnabled(true)
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue(NotificationPrefsStore(app).isNotificationsEnabled())
        val stateAfterOn = JSONObject(main.voiceBridge.getNotificationState())
        assertTrue(stateAfterOn.getBoolean("enabled"))
        assertFalse(stateAfterOn.getBoolean("live"))
        assertEquals("granted", stateAfterOn.getString("permission"))
        assertTrue(shadowOf(deck).lastEvaluatedJavascript.orEmpty().contains("__swipedeckAndroidNotifyState"))

        // Toggle live monitor ON via JS bridge.
        main.voiceBridge.setLiveMonitorEnabled(true)
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue(NotificationPrefsStore(app).isLiveMonitorEnabled())
        assertTrue(JSONObject(main.voiceBridge.getNotificationState()).getBoolean("live"))

        // Toggle OFF -> disables both and pushes updated state.
        main.voiceBridge.setNotificationsEnabled(false)
        shadowOf(Looper.getMainLooper()).idle()
        assertFalse(NotificationPrefsStore(app).isNotificationsEnabled())
        assertFalse(NotificationPrefsStore(app).isLiveMonitorEnabled())

        // Permanently denied permission -> enabling reverts to OFF with permission="denied",
        // and openOsNotificationSettings launches ACTION_APP_NOTIFICATION_SETTINGS.
        shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)
        NotificationPrefsStore(app).setRequestedNotificationPermission(true, sync = true)
        main.voiceBridge.setNotificationsEnabled(true)
        shadowOf(Looper.getMainLooper()).idle()
        val deniedJson = JSONObject(main.voiceBridge.getNotificationState())
        assertFalse(deniedJson.getBoolean("enabled"))
        assertEquals("denied", deniedJson.getString("permission"))

        main.voiceBridge.openOsNotificationSettings()
        shadowOf(Looper.getMainLooper()).idle()
        val launched = shadowOf(main).nextStartedActivity
        assertNotNull(launched)
        assertEquals(Settings.ACTION_APP_NOTIFICATION_SETTINGS, launched.action)
        assertEquals(main.packageName, launched.getStringExtra(Settings.EXTRA_APP_PACKAGE))

        // User grants permission in OS settings and returns -> onResume pushes permission="granted".
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        controller.pause().resume()
        shadowOf(Looper.getMainLooper()).idle()
        val recoveredJson = JSONObject(main.voiceBridge.getNotificationState())
        assertEquals("granted", recoveredJson.getString("permission"))
        assertNull(shadowOf(main).nextStartedActivity)
    }
}
