package com.ximanuki.swipedeck

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

data class WebViewCallbacks(
    val onOpenExternalUrl: (Uri) -> Unit,
    val onShowFileChooser: (WebView, ValueCallback<Array<Uri>>, FileChooserSpec) -> Boolean = { _, _, _ -> false },
    val onShowCustomView: (View, WebChromeClient.CustomViewCallback?) -> Unit = { _, cb -> cb?.onCustomViewHidden() },
    val onHideCustomView: () -> Unit = {},
    val onMainFrameError: (failure: LoadFailure) -> Unit,
    val onHistoryChanged: () -> Unit = {},
    val onMainFrameReady: () -> Unit,
    val onMainFramePageFinished: (WebView, String?, Boolean) -> Unit = { _, _, _ -> },
    val onThemeDetected: (isDark: Boolean, themeColorHex: String?) -> Unit,
    val onLanguageDetected: (String) -> Unit = {},
)

/**
 * Configures a hardened, full-screen SWIPEDECK `WebView` host:
 * - Zero file/content access, zero mixed content, zero automatic popups.
 * - Strict same-origin retention; external `http(s)://` links launch the system browser.
 * - Dangerous top-level schemes (`javascript:`, `file:`, `content:`, `data:`) are blocked.
 * - Enables inline media & tactile SFX playback without extra gesture friction.
 */
object SwipedeckWebView {

    internal val backgroundTypes = setOf("image/jpeg", "image/png", "image/webp", "image/avif")
    private const val POPUP_CLEANUP_TIMEOUT_MS = 5_000L

    @SuppressLint("SetJavaScriptEnabled")
    fun create(
        context: Context,
        voiceBridge: AndroidVoiceBridge,
        configuredServerUrlProvider: () -> String?,
        callbacks: WebViewCallbacks,
        mediaBridge: AndroidMediaBridge? = null,
        webViewFactory: (Context) -> WebView = ::WebView,
    ): WebView {
        return webViewFactory(context).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            setBackgroundColor(AndroidColor.TRANSPARENT)
            overScrollMode = WebView.OVER_SCROLL_NEVER

            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                mediaPlaybackRequiresUserGesture = false
                setSupportMultipleWindows(true)
                javaScriptCanOpenWindowsAutomatically = false
                allowFileAccess = false
                allowContentAccess = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                safeBrowsingEnabled = true
                useWideViewPort = true
                loadWithOverviewMode = true
                builtInZoomControls = false
                displayZoomControls = false
            }

            addJavascriptInterface(voiceBridge, AndroidVoiceBridge.JS_INTERFACE_NAME)
            if (mediaBridge != null) {
                addJavascriptInterface(mediaBridge, AndroidMediaBridge.JS_INTERFACE_NAME)
                setDownloadListener { url, _, contentDisposition, mimeType, _ ->
                    mediaBridge.handleDownloadListener(url, contentDisposition, mimeType)
                }
            }

            webViewClient = DeckWebViewClient(
                configuredServerUrlProvider = configuredServerUrlProvider,
                callbacks = callbacks,
            )

            webChromeClient = object : WebChromeClient() {
                override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                    if (view == null) {
                        callback?.onCustomViewHidden()
                        return
                    }
                    callbacks.onShowCustomView(view, callback)
                }

                override fun onHideCustomView() {
                    callbacks.onHideCustomView()
                }

                override fun onShowFileChooser(
                    view: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?,
                ): Boolean {
                    val caller = view ?: return false
                    val request = fileChooserParams ?: return false
                    val result = filePathCallback ?: return false
                    if (!OriginGuard.isSameOrigin(caller.url, configuredServerUrlProvider())) return false
                    val spec = WebFileChooser.parseRequest(
                        mode = request.mode,
                        acceptTypes = request.acceptTypes,
                        isCaptureEnabled = request.isCaptureEnabled,
                    ) ?: return false
                    return callbacks.onShowFileChooser(caller, result, spec)
                }

                override fun onCreateWindow(
                    view: WebView?,
                    isDialog: Boolean,
                    isUserGesture: Boolean,
                    resultMsg: Message?,
                ): Boolean {
                    if (!isUserGesture) return false
                    val parent = view ?: return false
                    val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false

                    // Route target="_blank" links safely to the external browser without rendering in-app.
                    val mainHandler = Handler(Looper.getMainLooper())
                    val temp = WebView(parent.context)
                    val destroyed = AtomicBoolean(false)
                    val fallbackCleanup = Runnable {
                        if (destroyed.compareAndSet(false, true)) {
                            temp.stopLoading()
                            temp.destroy()
                        }
                    }
                    fun scheduleDestroy(child: WebView?) {
                        val target = child ?: temp
                        if (destroyed.compareAndSet(false, true)) {
                            mainHandler.removeCallbacks(fallbackCleanup)
                            target.stopLoading()
                            mainHandler.post { target.destroy() }
                        }
                    }

                    temp.settings.apply {
                        javaScriptEnabled = false
                        allowFileAccess = false
                        allowContentAccess = false
                        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    }
                    temp.webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(
                            child: WebView?,
                            request: WebResourceRequest?,
                        ): Boolean {
                            val targetUri = request?.url
                            if (targetUri != null && OriginGuard.isAllowedExternalUrl(targetUri.toString())) {
                                callbacks.onOpenExternalUrl(targetUri)
                            }
                            scheduleDestroy(child)
                            return true
                        }

                        override fun onPageFinished(child: WebView?, url: String?) {
                            scheduleDestroy(child)
                        }

                        override fun onReceivedError(
                            child: WebView?,
                            request: WebResourceRequest?,
                            error: WebResourceError?,
                        ) {
                            scheduleDestroy(child)
                        }
                    }
                    mainHandler.postDelayed(fallbackCleanup, POPUP_CLEANUP_TIMEOUT_MS)
                    transport.webView = temp
                    resultMsg.sendToTarget()
                    return true
                }
            }
        }
    }

    internal fun resetMainFrameFailure(view: WebView?) {
        (view?.webViewClient as? DeckWebViewClient)?.resetMainFrameFailure()
    }

    internal class DeckWebViewClient(
        private val configuredServerUrlProvider: () -> String?,
        private val callbacks: WebViewCallbacks,
    ) : WebViewClient() {
        private var mainFrameFailed = false
        private var failedPageFinished = false
        private var mainFrameUrl: String? = null

        private fun fail(failure: LoadFailure) {
            mainFrameFailed = true
            failedPageFinished = false
            callbacks.onMainFrameError(failure)
        }

        fun resetMainFrameFailure() {
            failedPageFinished = false
            mainFrameFailed = false
        }

        override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
            // Chromium can report HTTP failures before onPageStarted. Only reset a finished failure.
            if (failedPageFinished) resetMainFrameFailure()
            mainFrameUrl = url
            super.onPageStarted(view, url, favicon)
        }

        override fun shouldOverrideUrlLoading(
            view: WebView?,
            request: WebResourceRequest?,
        ): Boolean {
            val uri = request?.url ?: return true
            return handleNavigation(uri, configuredServerUrlProvider(), callbacks.onOpenExternalUrl)
        }

        override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
            super.doUpdateVisitedHistory(view, url, isReload)
            callbacks.onHistoryChanged()
        }

        override fun onPageCommitVisible(view: WebView?, url: String?) {
            super.onPageCommitVisible(view, url)
            if (!mainFrameFailed && OriginGuard.isSameOrigin(url, configuredServerUrlProvider())) {
                callbacks.onMainFrameReady()
            }
        }

        override fun onPageFinished(view: WebView?, url: String?) {
            super.onPageFinished(view, url)
            val failed = mainFrameFailed
            // Chromium may finish its own error document twice. Neither is a usable deck.
            failedPageFinished = failed
            val succeeded = !failed && OriginGuard.isSameOrigin(url, configuredServerUrlProvider())
            if (view != null && succeeded) {
                syncThemeFromDocument(view, callbacks.onLanguageDetected, callbacks.onThemeDetected)
            }
            callbacks.onMainFrameReady()
            if (view != null && !failed) {
                callbacks.onMainFramePageFinished(view, url, succeeded)
            }
        }

        override fun onReceivedSslError(
            view: WebView?, handler: android.webkit.SslErrorHandler?, error: android.net.http.SslError?,
        ) {
            handler?.cancel()
            if (error != null && error.url == (mainFrameUrl ?: view?.url)) {
                fail(LoadFailure.CERTIFICATE)
            }
        }

        override fun onReceivedError(
            view: WebView?,
            request: WebResourceRequest?,
            error: WebResourceError?,
        ) {
            if (request?.isForMainFrame == true) {
                val desc = error?.description?.toString().orEmpty()
                val code = error?.errorCode ?: 0
                fail(LoadFailure.web(code, desc))
            }
        }

        override fun onReceivedHttpError(
            view: WebView?,
            request: WebResourceRequest?,
            errorResponse: WebResourceResponse?,
        ) {
            val status = errorResponse?.statusCode ?: 0
            if (request?.isForMainFrame == true && status >= 400) {
                fail(LoadFailure.http(status))
            }
        }
    }

    internal fun handleNavigation(
        uri: Uri,
        configuredServerUrl: String?,
        onOpenExternalUrl: (Uri) -> Unit,
    ): Boolean {
        val url = uri.toString()
        return when (OriginGuard.decideNavigation(url, configuredServerUrl)) {
            NavigationDecision.ALLOW_IN_WEBVIEW -> false
            NavigationDecision.OPEN_EXTERNAL -> {
                onOpenExternalUrl(uri)
                true
            }
            NavigationDecision.BLOCK -> true
        }
    }

    internal fun syncThemeFromDocument(
        webView: WebView,
        onLanguageDetected: (String) -> Unit,
        onThemeDetected: (isDark: Boolean, themeColorHex: String?) -> Unit,
    ) {
        val script = """
            (function() {
              try {
                var mode = document.documentElement.getAttribute('data-mode');
                var meta = document.querySelector('meta[name="theme-color"]');
                return JSON.stringify({
                  isDark: document.body.hasAttribute('data-own-bg') ? document.body.hasAttribute('data-own-dark') : mode === 'dark',
                  themeColor: meta ? meta.getAttribute('content') : null,
                  language: document.documentElement.lang
                });
              } catch (e) {
                return null;
              }
            })()
        """.trimIndent()
        webView.evaluateJavascript(script) { raw ->
            if (raw.isNullOrBlank() || raw == "null") return@evaluateJavascript
            runCatching {
                val decoded = JSONObject("{\"v\":$raw}").optString("v", "")
                if (decoded.isBlank()) return@runCatching
                val obj = JSONObject(decoded)
                val isDark = obj.optBoolean("isDark", false)
                val colorHex = obj.optString("themeColor", "").takeIf { it.startsWith("#") }
                onThemeDetected(isDark, colorHex)
                onLanguageDetected(obj.optString("language", ""))
            }
        }
    }

    fun openExternally(context: Context, uri: Uri) {
        if (!OriginGuard.isAllowedExternalUrl(uri.toString())) return
        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
            addCategory(Intent.CATEGORY_BROWSABLE)
        }
        runCatching { context.startActivity(intent) }
    }
}
