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

/**
 * Origin-checked `@JavascriptInterface` bridge exposed as `window.SwipedeckAndroid`.
 *
 * Every privileged action (`startVoice`, `stopVoice`, `setThemeMode`) verifies on the main thread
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
        private val langRegex = Regex("^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$")

        fun sanitizeLang(raw: String?): String {
            val trimmed = raw?.trim().orEmpty()
            return if (trimmed.isNotEmpty() && langRegex.matches(trimmed)) trimmed else "ja-JP"
        }
    }
}
