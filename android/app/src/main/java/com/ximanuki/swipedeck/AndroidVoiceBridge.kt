package com.ximanuki.swipedeck

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.speech.RecognizerIntent
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * The native notification settings the web settings sheet reads and changes (#411). All members are
 * called on the main thread, after the origin check.
 */
interface NotificationSettingsHost {
    fun stateJson(): String
    fun setNotificationsEnabled(enabled: Boolean)
    fun setLiveMonitorEnabled(enabled: Boolean)

    object None : NotificationSettingsHost {
        override fun stateJson(): String = ""
        override fun setNotificationsEnabled(enabled: Boolean) = Unit
        override fun setLiveMonitorEnabled(enabled: Boolean) = Unit
    }
}

/**
 * Origin-checked `@JavascriptInterface` bridge exposed as `window.SwipedeckAndroid`.
 *
 * Every privileged action (voice, theme, settings, notification settings) verifies on the main thread
 * that the WebView's active document URL strictly matches the configured SWIPEDECK server origin
 * before invoking any Android capability.
 */
class AndroidVoiceBridge(
    private val context: Context,
    private val webViewProvider: () -> WebView?,
    private val configuredServerUrlProvider: () -> String?,
    private val onLaunchVoiceIntent: (lang: String) -> Unit,
    private val onStopVoice: () -> Unit,
    private val onThemeModeChanged: (isDark: Boolean) -> Unit,
    private val onOpenSettings: () -> Unit = {},
    private val mainHandler: Handler = Handler(Looper.getMainLooper()),
    private val notificationSettings: NotificationSettingsHost = NotificationSettingsHost.None,
) {

    @JavascriptInterface
    fun isVoiceAvailable(): Boolean {
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        val resolved = context.packageManager.queryIntentActivities(
            intent,
            PackageManager.MATCH_DEFAULT_ONLY,
        )
        return resolved.isNotEmpty()
    }

    @JavascriptInterface
    fun startVoice(lang: String?) {
        val safeLang = sanitizeLang(lang)
        runIfSameOrigin {
            onLaunchVoiceIntent(safeLang)
        }
    }

    @JavascriptInterface
    fun stopVoice() {
        runIfSameOrigin {
            onStopVoice()
        }
    }

    @JavascriptInterface
    fun setThemeMode(isDark: Boolean) {
        runIfSameOrigin {
            onThemeModeChanged(isDark)
        }
    }

    @JavascriptInterface
    fun openSettings() {
        runIfSameOrigin {
            onOpenSettings()
        }
    }

    /**
     * `{"enabled":…,"permission":"granted|denied|default","live":…,"chat":…}`, or `""` when the
     * calling document is not the configured server. JavaScript calls arrive on the WebView's bridge
     * thread while `WebView.getUrl()` is main-thread only, so the check hops to the main thread.
     */
    @JavascriptInterface
    fun getNotificationState(): String {
        val result = AtomicReference("")
        val read = Runnable {
            val webView = webViewProvider()
            if (webView != null && OriginGuard.isSameOrigin(webView.url, configuredServerUrlProvider())) {
                result.set(notificationSettings.stateJson())
            }
        }
        if (Looper.myLooper() == mainHandler.looper) {
            read.run()
            return result.get()
        }
        val done = CountDownLatch(1)
        val posted = mainHandler.post {
            try {
                read.run()
            } finally {
                done.countDown()
            }
        }
        // A busy main thread must not hang the page; the state is also pushed on every change.
        if (!posted || !done.await(STATE_READ_TIMEOUT_MS, TimeUnit.MILLISECONDS)) return ""
        return result.get()
    }

    @JavascriptInterface
    fun setNotificationsEnabled(enabled: Boolean) {
        runIfSameOrigin {
            notificationSettings.setNotificationsEnabled(enabled)
        }
    }

    @JavascriptInterface
    fun setLiveMonitorEnabled(enabled: Boolean) {
        runIfSameOrigin {
            notificationSettings.setLiveMonitorEnabled(enabled)
        }
    }

    /** JSON array of the waiting card ids the page has loaded; see [DeckSnapshot]. */
    @JavascriptInterface
    fun reportSeenCards(json: String?) {
        runIfSameOrigin {
            DeckSnapshot.reportCards(json)
        }
    }

    /** JSON object `{channelKey: newest unread reply time}` the page knows of; see [DeckSnapshot]. */
    @JavascriptInterface
    fun reportSeenReplies(json: String?) {
        runIfSameOrigin {
            DeckSnapshot.reportReplies(json)
        }
    }

    fun deliverNotificationState() {
        runIfSameOrigin { webView ->
            val quoted = JSONObject.quote(notificationSettings.stateJson())
            webView.evaluateJavascript("window.__swipedeckAndroidNotifyState?.($quoted)", null)
        }
    }

    fun deliverVoiceResult(transcript: String) {
        runIfSameOrigin { webView ->
            val quoted = JSONObject.quote(transcript)
            webView.evaluateJavascript("window.__swipedeckAndroidVoiceResult?.($quoted)", null)
        }
    }

    fun deliverVoiceError(code: String) {
        runIfSameOrigin { webView ->
            val quoted = JSONObject.quote(code)
            webView.evaluateJavascript("window.__swipedeckAndroidVoiceError?.($quoted)", null)
        }
    }

    fun deliverVoiceEnd() {
        runIfSameOrigin { webView ->
            webView.evaluateJavascript("window.__swipedeckAndroidVoiceEnd?.()", null)
        }
    }

    private fun runIfSameOrigin(action: (WebView) -> Unit) {
        mainHandler.post {
            val webView = webViewProvider() ?: return@post
            val configured = configuredServerUrlProvider()
            if (!OriginGuard.isSameOrigin(webView.url, configured)) {
                return@post
            }
            action(webView)
        }
    }

    companion object {
        const val JS_INTERFACE_NAME = "SwipedeckAndroid"
        private const val STATE_READ_TIMEOUT_MS = 1_000L
        private val langRegex = Regex("^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$")

        fun sanitizeLang(raw: String?): String {
            val trimmed = raw?.trim().orEmpty()
            return if (trimmed.isNotEmpty() && langRegex.matches(trimmed)) trimmed else "ja-JP"
        }
    }
}
