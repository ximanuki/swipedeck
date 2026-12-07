package com.ximanuki.swipedeck

import android.app.Activity
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color as AndroidColor
import android.os.Bundle
import android.speech.RecognizerIntent
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowInsetsControllerCompat
import com.ximanuki.swipedeck.ui.OfflineOverlay
import com.ximanuki.swipedeck.ui.SetupScreen
import com.ximanuki.swipedeck.ui.SetupStatus
import com.ximanuki.swipedeck.ui.SmokedSlateDark
import com.ximanuki.swipedeck.ui.SmokedSlateLight
import com.ximanuki.swipedeck.ui.SwipedeckTheme
import java.util.Collections
import java.util.WeakHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

class MainActivity : ComponentActivity() {

    private lateinit var configStore: ServerConfigStore
    private lateinit var voiceBridge: AndroidVoiceBridge
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val healthCheckSeq = AtomicInteger(0)
    private val destroyedWebViews = Collections.newSetFromMap(WeakHashMap<WebView, Boolean>())

    private var webView: WebView? = null
    private var activeServerUrl by mutableStateOf<String?>(null)
    private var showSetup by mutableStateOf(false)
    private var setupUrlInput by mutableStateOf("")
    private var setupStatus by mutableStateOf<SetupStatus>(SetupStatus.Idle)
    private var offlineError by mutableStateOf<String?>(null)
    private var isDarkChrome by mutableStateOf(true)
    private var chromeCanvasColor by mutableStateOf<Color?>(null)
    private var lastLoadedUrl: String? = null

    private val voiceLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        when (result.resultCode) {
            Activity.RESULT_OK -> {
                val matches = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
                val transcript = matches?.firstOrNull()?.trim().orEmpty()
                if (transcript.isNotEmpty()) {
                    voiceBridge.deliverVoiceResult(transcript)
                } else {
                    voiceBridge.deliverVoiceError("no-speech")
                }
                voiceBridge.deliverVoiceEnd()
            }
            Activity.RESULT_CANCELED -> {
                voiceBridge.deliverVoiceEnd()
            }
            else -> {
                voiceBridge.deliverVoiceError("aborted")
                voiceBridge.deliverVoiceEnd()
            }
        }
    }

    private val backCallback = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
            if (showSetup && activeServerUrl != null) {
                healthCheckSeq.incrementAndGet()
                showSetup = false
                setupStatus = SetupStatus.Idle
                return
            }
            if (offlineError != null) {
                finish()
                return
            }
            val currentWebView = webView
            if (currentWebView == null || showSetup) {
                finish()
                return
            }
            val closeOverlayScript = """
                (function() {
                  try {
                    if (typeof window.__swipedeckAndroidCanClose === 'function' && window.__swipedeckAndroidCanClose()) {
                      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                      return true;
                    }
                  } catch (e) {}
                  return false;
                })()
            """.trimIndent()
            currentWebView.evaluateJavascript(closeOverlayScript) { result ->
                if (webView !== currentWebView || isFinishing || isDestroyed) return@evaluateJavascript
                if (result == "true") return@evaluateJavascript
                if (currentWebView.canGoBack()) {
                    currentWebView.goBack()
                } else {
                    finish()
                }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        configStore = ServerConfigStore(applicationContext)
        isDarkChrome = isSystemNightMode()
        applySystemBarAppearance(isDarkChrome)

        val initialUrl = configStore.getEffectiveUrl()
        activeServerUrl = initialUrl
        setupUrlInput = initialUrl.orEmpty()
        showSetup = initialUrl == null || isOpenSetupIntent(intent)

        voiceBridge = AndroidVoiceBridge(
            context = applicationContext,
            webViewProvider = { webView },
            configuredServerUrlProvider = { activeServerUrl },
            onLaunchVoiceIntent = { lang -> launchVoiceRecognition(lang) },
            onStopVoice = { voiceBridge.deliverVoiceEnd() },
            onThemeModeChanged = { isDark ->
                isDarkChrome = isDark
                chromeCanvasColor = null
                applySystemBarAppearance(isDark)
                webView?.let { wv ->
                    SwipedeckWebView.syncThemeFromDocument(wv) { detectedDark, hex ->
                        if (webView === wv) {
                            isDarkChrome = detectedDark
                            chromeCanvasColor = parseHexColor(hex)
                            applySystemBarAppearance(detectedDark)
                        }
                    }
                }
            },
        )

        onBackPressedDispatcher.addCallback(this, backCallback)

        setContent {
            val effectiveDark = if (showSetup) isSystemNightMode() else isDarkChrome
            LaunchedEffect(effectiveDark) {
                applySystemBarAppearance(effectiveDark)
            }

            SwipedeckTheme(darkTheme = effectiveDark) {
                val targetUrl = activeServerUrl
                if (showSetup || targetUrl == null) {
                    SetupScreen(
                        urlInput = setupUrlInput,
                        onUrlChange = {
                            setupUrlInput = it
                            if (setupStatus is SetupStatus.Error) {
                                setupStatus = SetupStatus.Idle
                            }
                        },
                        status = setupStatus,
                        canCancel = targetUrl != null,
                        appVersion = BuildConfig.VERSION_NAME,
                        onConnect = { verifyAndConnect(setupUrlInput) },
                        onCancel = {
                            healthCheckSeq.incrementAndGet()
                            setupStatus = SetupStatus.Idle
                            showSetup = false
                        },
                    )
                } else {
                    val containerBg = chromeCanvasColor
                        ?: if (isDarkChrome) SmokedSlateDark.canvas else SmokedSlateLight.canvas
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(containerBg),
                    ) {
                        AndroidView(
                            modifier = Modifier
                                .fillMaxSize()
                                .windowInsetsPadding(WindowInsets.safeDrawing.union(WindowInsets.ime)),
                            factory = { ctx ->
                                var createdRef: WebView? = null
                                SwipedeckWebView.create(
                                    context = ctx,
                                    voiceBridge = voiceBridge,
                                    configuredServerUrlProvider = { activeServerUrl },
                                    callbacks = WebViewCallbacks(
                                        onOpenExternalUrl = { uri ->
                                            if (createdRef != null && webView === createdRef) {
                                                SwipedeckWebView.openExternally(this@MainActivity, uri)
                                            }
                                        },
                                        onMainFrameError = { detail ->
                                            if (createdRef != null && webView === createdRef) {
                                                offlineError = detail
                                            }
                                        },
                                        onMainFrameReady = {
                                            if (createdRef != null && webView === createdRef) {
                                                /* keep offlineError if set during load */
                                            }
                                        },
                                        onThemeDetected = { isDark, hex ->
                                            if (createdRef != null && webView === createdRef) {
                                                isDarkChrome = isDark
                                                chromeCanvasColor = parseHexColor(hex)
                                                applySystemBarAppearance(isDark)
                                            }
                                        },
                                    ),
                                ).also { created ->
                                    createdRef = created
                                    webView = created
                                    lastLoadedUrl = targetUrl
                                    offlineError = null
                                    created.loadUrl(targetUrl)
                                }
                            },
                            update = { view ->
                                if (lastLoadedUrl != targetUrl) {
                                    lastLoadedUrl = targetUrl
                                    offlineError = null
                                    view.loadUrl(targetUrl)
                                }
                            },
                            onRelease = { view ->
                                releaseWebView(view)
                            },
                        )

                        val currentError = offlineError
                        if (currentError != null) {
                            OfflineOverlay(
                                serverUrl = targetUrl,
                                errorDetail = currentError,
                                onRetry = {
                                    offlineError = null
                                    webView?.loadUrl(targetUrl)
                                },
                                onChangeUrl = {
                                    healthCheckSeq.incrementAndGet()
                                    setupUrlInput = targetUrl
                                    setupStatus = SetupStatus.Idle
                                    showSetup = true
                                },
                            )
                        }
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (isOpenSetupIntent(intent)) {
            healthCheckSeq.incrementAndGet()
            setupUrlInput = activeServerUrl.orEmpty()
            setupStatus = SetupStatus.Idle
            showSetup = true
        }
    }

    override fun onResume() {
        super.onResume()
        webView?.onResume()
    }

    override fun onPause() {
        webView?.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        healthCheckSeq.incrementAndGet()
        ioExecutor.shutdownNow()
        webView?.let { releaseWebView(it) }
        super.onDestroy()
    }

    private fun releaseWebView(view: WebView) {
        if (destroyedWebViews.add(view)) {
            view.stopLoading()
            view.removeJavascriptInterface(AndroidVoiceBridge.JS_INTERFACE_NAME)
            view.destroy()
        }
        if (webView === view) {
            webView = null
            lastLoadedUrl = null
        }
    }

    private fun verifyAndConnect(rawInput: String) {
        val seq = healthCheckSeq.incrementAndGet()
        val trimmed = rawInput.trim()
        when (val validation = ServerUrlValidator.validate(trimmed)) {
            is ServerUrlResult.Invalid -> {
                setupStatus = SetupStatus.Error(validation.message)
                return
            }
            is ServerUrlResult.Valid -> {
                setupUrlInput = validation.normalizedUrl
            }
        }

        setupStatus = SetupStatus.Checking
        ioExecutor.execute {
            val result = HealthChecker.check(trimmed)
            runOnUiThread {
                if (seq != healthCheckSeq.get() || isFinishing || isDestroyed) {
                    return@runOnUiThread
                }
                when (result) {
                    is HealthCheckResult.Healthy -> {
                        configStore.saveUrl(result.normalizedUrl)
                        activeServerUrl = result.normalizedUrl
                        setupUrlInput = result.normalizedUrl
                        offlineError = null
                        lastLoadedUrl = null
                        setupStatus = SetupStatus.Idle
                        showSetup = false
                    }
                    is HealthCheckResult.Unhealthy -> {
                        setupStatus = SetupStatus.Error(result.message)
                    }
                }
            }
        }
    }

    private fun launchVoiceRecognition(lang: String) {
        val prompt = if (lang.startsWith("en", ignoreCase = true)) {
            getString(R.string.voice_prompt_en)
        } else {
            getString(R.string.voice_prompt_ja)
        }
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, lang)
            putExtra(RecognizerIntent.EXTRA_PROMPT, prompt)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        }
        runCatching {
            voiceLauncher.launch(intent)
        }.onFailure {
            voiceBridge.deliverVoiceError("service-not-allowed")
            voiceBridge.deliverVoiceEnd()
        }
    }

    private fun applySystemBarAppearance(isDark: Boolean) {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = !isDark
        controller.isAppearanceLightNavigationBars = !isDark
    }

    private fun isSystemNightMode(): Boolean {
        val mask = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        return mask == Configuration.UI_MODE_NIGHT_YES
    }

    private fun isOpenSetupIntent(intent: Intent?): Boolean {
        if (intent == null) return false
        return intent.action == ACTION_OPEN_SETUP || intent.getBooleanExtra(EXTRA_OPEN_SETUP, false)
    }

    private fun parseHexColor(hex: String?): Color? {
        if (hex.isNullOrBlank()) return null
        return runCatching { Color(AndroidColor.parseColor(hex)) }.getOrNull()
    }

    companion object {
        const val ACTION_OPEN_SETUP = "com.ximanuki.swipedeck.ACTION_OPEN_SETUP"
        const val EXTRA_OPEN_SETUP = "com.ximanuki.swipedeck.EXTRA_OPEN_SETUP"
    }
}
