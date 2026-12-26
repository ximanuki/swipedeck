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
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

/**
 * Native notification settings and seen-state host called on the main thread after origin validation.
 */
interface NotificationSettingsHost {
    fun stateJson(): String
    fun setNotificationsEnabled(enabled: Boolean)
    fun setLiveMonitorEnabled(enabled: Boolean)
    fun openOsNotificationSettings() = Unit
    fun reportSeenCards(json: String) = Unit
    fun reportSeenReplies(json: String) = Unit

    object None : NotificationSettingsHost {
        override fun stateJson(): String = ""
        override fun setNotificationsEnabled(enabled: Boolean) = Unit
        override fun setLiveMonitorEnabled(enabled: Boolean) = Unit
    }
}

/**
 * Origin-checked `@JavascriptInterface` bridge exposed as `window.SwipedeckAndroid`.
 *
 * Every action, `getAppVersion`, and notification settings method verifies on the main thread
 * that the WebView's active document URL strictly matches the configured SWIPEDECK server origin
 * before invoking any Android capability.
 */
class AndroidVoiceBridge(
    private val context: Context,
    private val appVersion: String = "",
    private val webViewProvider: () -> WebView?,
    private val configuredServerUrlProvider: () -> String?,
    private val onLaunchVoiceIntent: (lang: String) -> Unit,
    private val onStopVoice: () -> Unit,
    private val onThemeModeChanged: (isDark: Boolean) -> Unit,
    private val onOpenSettings: () -> Unit = {},
    private val mainHandler: Handler = Handler(Looper.getMainLooper()),
    private val onOverlayChanged: (Boolean) -> Unit = {},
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

    /**
     * This app's version name, or `""` when the calling document is not the configured server.
     * JavaScript calls arrive on the WebView's bridge thread while `WebView.getUrl()` is main-thread
     * only, so the check hops there; a busy main thread must not hang the page, hence the timeout.
     */
    @JavascriptInterface
    fun getAppVersion(): String {
        val read = FutureTask {
            val url = webViewProvider()?.url
            if (OriginGuard.isSameOrigin(url, configuredServerUrlProvider())) appVersion else ""
        }
        if (Looper.myLooper() == mainHandler.looper) read.run() else mainHandler.post(read)
        return runCatching { read.get(VERSION_READ_TIMEOUT_MS, TimeUnit.MILLISECONDS) }.getOrDefault("")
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
    fun setOverlayOpen(open: Boolean) {
        runIfSameOrigin { onOverlayChanged(open) }
    }

    @JavascriptInterface
    fun openSettings() {
        runIfSameOrigin {
            onOpenSettings()
        }
    }

    /**
     * Native notification state JSON (`enabled`, `live`, `permission`, `canOpenOsSettings`),
     * or `""` when the calling document does not match the configured server origin or times out.
     */
    @JavascriptInterface
    fun getNotificationState(): String {
        val read = FutureTask {
            val url = webViewProvider()?.url
            if (OriginGuard.isSameOrigin(url, configuredServerUrlProvider())) {
                notificationSettings.stateJson()
            } else {
                ""
            }
        }
        if (Looper.myLooper() == mainHandler.looper) read.run() else mainHandler.post(read)
        return runCatching { read.get(STATE_READ_TIMEOUT_MS, TimeUnit.MILLISECONDS) }.getOrDefault("")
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

    @JavascriptInterface
    fun openOsNotificationSettings() {
        runIfSameOrigin {
            notificationSettings.openOsNotificationSettings()
        }
    }

    @JavascriptInterface
    fun reportSeenCards(json: String?) {
        if (json == null || json.length > DeckSnapshot.MAX_REPORT_LENGTH) return
        runIfSameOrigin {
            notificationSettings.reportSeenCards(json)
        }
    }

    @JavascriptInterface
    fun reportSeenReplies(json: String?) {
        if (json == null || json.length > DeckSnapshot.MAX_REPORT_LENGTH) return
        runIfSameOrigin {
            notificationSettings.reportSeenReplies(json)
        }
    }

    fun deliverNotificationState(stateJson: String) {
        runIfSameOrigin { webView ->
            val quoted = JSONObject.quote(stateJson)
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
        private const val VERSION_READ_TIMEOUT_MS = 1_000L
        private const val STATE_READ_TIMEOUT_MS = 1_000L
        private val langRegex = Regex("^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$")

        fun sanitizeLang(raw: String?): String {
            val trimmed = raw?.trim().orEmpty()
            return if (trimmed.isNotEmpty() && langRegex.matches(trimmed)) trimmed else "ja-JP"
        }
    }
}
