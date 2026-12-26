package com.ximanuki.swipedeck

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color as AndroidColor
import android.os.Build
import android.os.Bundle
import android.net.Uri
import android.provider.OpenableColumns
import android.provider.Settings
import android.webkit.ValueCallback
import android.speech.RecognizerIntent
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowInsetsControllerCompat
import com.ximanuki.swipedeck.ui.DuckieBrandMark
import com.ximanuki.swipedeck.ui.OfflineOverlay
import com.ximanuki.swipedeck.ui.QrScannerScreen
import com.ximanuki.swipedeck.ui.SetupScreen
import com.ximanuki.swipedeck.ui.SetupStatus
import com.ximanuki.swipedeck.ui.SmokedSlateDark
import com.ximanuki.swipedeck.ui.SmokedSlateLight
import com.ximanuki.swipedeck.ui.SwipedeckTheme
import org.json.JSONObject
import java.util.Collections
import java.util.Locale
import java.util.WeakHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

class MainActivity : ComponentActivity() {

    private lateinit var configStore: ServerConfigStore
    private lateinit var notificationPrefs: NotificationPrefsStore
    internal lateinit var voiceBridge: AndroidVoiceBridge
    private lateinit var mediaBridge: AndroidMediaBridge
    private lateinit var fullscreenController: WebFullscreenController
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val healthCheckSeq = AtomicInteger(0)
    private val destroyedWebViews = Collections.newSetFromMap(WeakHashMap<WebView, Boolean>())

    private var webView: WebView? = null
    /** Notification tap waiting for the main frame to finish loading (survives offline Retry until delivered). */
    internal var pendingOpenTarget: OpenTarget.IntentOpen? = null
    private var activeServerUrl by mutableStateOf<String?>(null)
    private var showSetup by mutableStateOf(false)
    private var showQrScanner by mutableStateOf(false)
    private var setupUrlInput by mutableStateOf("")
    private var setupStatus by mutableStateOf<SetupStatus>(SetupStatus.Idle)
    private var notificationsEnabled by mutableStateOf(false)
    private var liveMonitorEnabled by mutableStateOf(false)
    private var notificationPermissionDenied by mutableStateOf(false)
    private var offlineError by mutableStateOf<String?>(null)
    internal var waitingForFrame by mutableStateOf(true)
    private var isDarkChrome by mutableStateOf(true)
    private var chromeCanvasColor by mutableStateOf<Color?>(null)
    private var lastLoadedUrl: String? = null
    private var lastDeliveredNotificationState: String? = null

    /** Between `onResume` and `onPause`: only then may the app open a screen, or count as looked at. */
    private var inFront = false

    /** Words about a chat file's save (text and length) that came while the app was not in front. */
    private val waitingToasts = mutableListOf<Pair<String, Int>>()

    // Request explicit user-selected documents via Android SAF (`ACTION_OPEN_DOCUMENT`).
    // No storage permissions, no file:// URIs and no persisted document grants.
    private val pendingFileChooser = PendingFileChooserSlot<WebView, Array<Uri>>()
    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { activityResult ->
        val owner = pendingFileChooser.owner
        val spec = pendingFileChooser.spec
        if (owner == null || spec == null || owner !== webView ||
            !OriginGuard.isSameOrigin(owner.url, activeServerUrl)
        ) {
            pendingFileChooser.cancel()
            return@registerForActivityResult
        }
        val selected = WebFileChooser.extractSelectedUris(
            resultCode = activityResult.resultCode,
            data = activityResult.data,
            allowMultiple = spec.allowMultiple,
        )
        val valid = selected.filter { uri ->
            val mimeType = runCatching { contentResolver.getType(uri) }.getOrNull()
            val displayName = queryDisplayName(uri)
            WebFileChooser.isAllowedSelection(
                scheme = uri.scheme,
                mimeType = mimeType,
                displayName = displayName,
                spec = spec,
            )
        }
        if (valid.isNotEmpty()) {
            pendingFileChooser.complete(webView, valid.toTypedArray())
        } else {
            pendingFileChooser.cancel()
        }
    }

    private fun launchFileChooser(
        owner: WebView,
        result: ValueCallback<Array<Uri>>,
        spec: FileChooserSpec,
    ): Boolean {
        if (webView !== owner || isFinishing || isDestroyed) return false
        pendingFileChooser.begin(owner, spec) { uris -> result.onReceiveValue(uris) }
        val intent = WebFileChooser.buildOpenDocumentIntent(spec)
        return runCatching {
            fileChooserLauncher.launch(intent)
            true
        }.getOrElse {
            pendingFileChooser.abortWithoutDelivery()
            false
        }
    }

    private fun queryDisplayName(uri: Uri): String? = runCatching {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0) cursor.getString(idx) else null
            } else {
                null
            }
        }
    }.getOrNull()

    private val createDocumentLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        if (::mediaBridge.isInitialized) {
            mediaBridge.onCreateDocumentResult(result.resultCode, result.data?.data)
        }
    }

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

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            notificationPermissionDenied = false
            applyNotificationsEnabled(true)
        } else {
            notificationPermissionDenied = true
            applyNotificationsEnabled(false)
        }
        deliverNotificationState(force = true)
    }

    private val backCallback = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
            if (::fullscreenController.isInitialized && fullscreenController.onBackPressed()) {
                return
            }
            if (showQrScanner) {
                showQrScanner = false
                return
            }
            if (showSetup && activeServerUrl != null) {
                healthCheckSeq.incrementAndGet()
                showSetup = false
                setupStatus = SetupStatus.Idle
                deliverNotificationState()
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
                    const dlg = Array.from(document.querySelectorAll("dialog[open]")).at(-1);
                    if (dlg) {
                      if (typeof dlg.requestClose === "function") dlg.requestClose();
                      else if (dlg.dispatchEvent(new Event("cancel", { cancelable:true }))) dlg.close();
                      return true;
                    }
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
        notificationPrefs = NotificationPrefsStore(applicationContext)
        // The WebView starts transparent. Reuse only the last canvas and tone,
        // never the selected photo, HTML, user text or account data.
        isDarkChrome = configStore.lastDarkTone(isSystemNightMode())
        chromeCanvasColor = parseHexColor(configStore.lastCanvas())
        applySystemBarAppearance(isDarkChrome)

        val initialUrl = configStore.getEffectiveUrl()
        activeServerUrl = initialUrl
        setupUrlInput = initialUrl.orEmpty()
        showSetup = initialUrl == null || isOpenSetupIntent(intent)
        if (savedInstanceState == null && !isOpenSetupIntent(intent)) {
            pendingOpenTarget = OpenTarget.fromIntentWithTrust(intent, notificationPrefs.getOrCreateTapToken())
                ?.takeUnless { it.target.isAggregate && !it.trusted }
        }

        notificationsEnabled = notificationPrefs.isNotificationsEnabled()
        liveMonitorEnabled = notificationPrefs.isLiveMonitorEnabled()
        lastDeliveredNotificationState = buildNotificationStateJson()

        // Ensure notification channels exist and keep previously opted-in background checks synced
        // without ever prompting for POST_NOTIFICATIONS on cold start.
        SwipedeckNotifications.ensureChannels(applicationContext)
        if (notificationsEnabled && SwipedeckNotifications.hasEffectiveNotificationPermission(applicationContext)) {
            SwipedeckNotifications.syncBackgroundMonitoring(applicationContext, triggerImmediateCheck = false)
        }

        voiceBridge = AndroidVoiceBridge(
            context = applicationContext,
            appVersion = BuildConfig.VERSION_NAME,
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
                            useDeckColor(detectedDark, hex)
                        }
                    }
                }
            },
            onOpenSettings = {
                healthCheckSeq.incrementAndGet()
                setupUrlInput = activeServerUrl.orEmpty()
                setupStatus = SetupStatus.Idle
                showQrScanner = false
                showSetup = true
            },
            notificationSettings = object : NotificationSettingsHost {
                override fun stateJson(): String = buildNotificationStateJson()
                override fun setNotificationsEnabled(enabled: Boolean) = handleNotificationsToggle(enabled)
                override fun setLiveMonitorEnabled(enabled: Boolean) = handleLiveMonitorToggle(enabled)
                override fun openOsNotificationSettings() = launchOsNotificationSettings()
                override fun reportSeenCards(json: String) = DeckSnapshot.reportCards(json)
                override fun reportSeenReplies(json: String) = DeckSnapshot.reportReplies(json)
            },
        )

        mediaBridge = AndroidMediaBridge(
            context = applicationContext,
            webViewProvider = { webView },
            configuredServerUrlProvider = { activeServerUrl },
            onLaunchCreateDocument = { intent ->
                if (isFinishing || isDestroyed) {
                    false
                } else {
                    rememberPageLanguage()
                    runCatching {
                        createDocumentLauncher.launch(intent)
                        true
                    }.getOrDefault(false)
                }
            },
            onLaunchShareChooser = { chooser ->
                if (isFinishing || isDestroyed) {
                    false
                } else {
                    runCatching {
                        startActivity(chooser)
                        true
                    }.getOrDefault(false)
                }
            },
            onDownloadListenerFeedback = { savedName, errorCode ->
                if (!isFinishing && !isDestroyed) {
                    val interrupted = errorCode == AndroidMediaBridge.CODE_PICKER_INTERRUPTED
                    val msg = when {
                        savedName != null -> getString(R.string.media_saved_toast, savedName)
                        interrupted -> getString(
                            if (configStore.lastLanguage(Locale.getDefault().language) == "ja") {
                                R.string.media_save_interrupted_ja
                            } else {
                                R.string.media_save_interrupted_en
                            },
                        )
                        else -> getString(
                            R.string.media_save_failed_toast,
                            getString(AndroidMediaBridge.failureReasonRes(errorCode)),
                        )
                    }
                    // The page is loading again at that moment: leave time to notice the words.
                    val length = if (interrupted) Toast.LENGTH_LONG else Toast.LENGTH_SHORT
                    waitingToasts += msg to length
                    if (inFront) showWaitingToasts()
                }
            },
            isInFront = { inFront },
        )
        mediaBridge.pickerOpenedAt = savedInstanceState?.getLong(STATE_PICKER_OPENED_AT)?.takeIf { it > 0L }

        fullscreenController = WebFullscreenController(
            activity = this,
            onRestoreAppearance = {
                val effectiveDark = when {
                    showQrScanner -> true
                    showSetup -> isSystemNightMode()
                    else -> isDarkChrome
                }
                applySystemBarAppearance(effectiveDark)
            },
        )

        onBackPressedDispatcher.addCallback(this, backCallback)

        setContent {
            val effectiveDark = when {
                showQrScanner -> true
                showSetup -> isSystemNightMode()
                else -> isDarkChrome
            }
            LaunchedEffect(effectiveDark) {
                applySystemBarAppearance(effectiveDark)
            }

            SwipedeckTheme(darkTheme = effectiveDark) {
                val targetUrl = activeServerUrl
                when {
                    showQrScanner -> {
                        QrScannerScreen(
                            onUrlScanned = { canonicalUrl ->
                                showQrScanner = false
                                showSetup = true
                                setupUrlInput = canonicalUrl
                                verifyAndConnect(canonicalUrl)
                            },
                            onBack = {
                                showQrScanner = false
                            },
                        )
                    }
                    showSetup || targetUrl == null -> {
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
                                deliverNotificationState()
                            },
                            onScanQr = {
                                healthCheckSeq.incrementAndGet()
                                setupStatus = SetupStatus.Idle
                                showQrScanner = true
                            },
                            notificationsEnabled = notificationsEnabled,
                            liveMonitorEnabled = liveMonitorEnabled,
                            notificationPermissionDenied = notificationPermissionDenied,
                            onToggleNotifications = { enabled ->
                                handleNotificationsToggle(enabled)
                            },
                            onToggleLiveMonitor = { enabled ->
                                handleLiveMonitorToggle(enabled)
                            },
                        )
                    }
                    else -> {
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
                                factory = { ctx -> createDeckWebView(ctx, targetUrl) },
                                update = { view ->
                                    if (lastLoadedUrl != targetUrl) {
                                        lastLoadedUrl = targetUrl
                                        offlineError = null
                                        waitingForFrame = true
                                        SwipedeckWebView.resetMainFrameFailure(view)
                                        view.loadUrl(targetUrl)
                                    }
                                },
                                onRelease = { view ->
                                    releaseWebView(view)
                                },
                            )

                            val currentError = offlineError
                            if (currentError == null) {
                                AnimatedVisibility(
                                    visible = waitingForFrame,
                                    enter = EnterTransition.None,
                                    exit = fadeOut(tween(240)),
                                ) {
                                    val loading = stringResource(R.string.loading_deck)
                                    Box(
                                        modifier = Modifier.fillMaxSize()
                                            .background(containerBg)
                                            .semantics { contentDescription = loading },
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        DuckieBrandMark(modifier = Modifier.size(46.dp))
                                    }
                                }
                            }
                            if (currentError != null) {
                                OfflineOverlay(
                                    serverUrl = targetUrl,
                                    errorDetail = currentError,
                                    onRetry = {
                                        offlineError = null
                                        waitingForFrame = true
                                        SwipedeckWebView.resetMainFrameFailure(webView)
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
    }

    /** The system may restart this screen while the folder picker covers it. */
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (::mediaBridge.isInitialized) mediaBridge.pickerOpenedAt?.let { outState.putLong(STATE_PICKER_OPENED_AT, it) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (isOpenSetupIntent(intent)) {
            healthCheckSeq.incrementAndGet()
            setupUrlInput = activeServerUrl.orEmpty()
            setupStatus = SetupStatus.Idle
            showQrScanner = false
            showSetup = true
            return
        }
        val open = OpenTarget.fromIntentWithTrust(intent, notificationPrefs.getOrCreateTapToken())
        if (open != null) {
            if (open.target.isAggregate && !open.trusted) return
            if (openTarget(open)) return
        }
        if (intent.getBooleanExtra(EXTRA_REFRESH_WEBVIEW, false)) {
            val targetUrl = activeServerUrl
            if (targetUrl != null) {
                showQrScanner = false
                showSetup = false
                val pageFailed = offlineError != null
                offlineError = null
                webView?.let { wv ->
                    if (lastLoadedUrl != targetUrl) {
                        lastLoadedUrl = targetUrl
                        SwipedeckWebView.resetMainFrameFailure(wv)
                        wv.loadUrl(targetUrl)
                    } else if (pageFailed || !mediaBridge.pageAwaitsResult()) {
                        // Not while a save or a share is under way or unseen: loading again would drop it.
                        // The page reads the list again by itself when it is shown.
                        SwipedeckWebView.resetMainFrameFailure(wv)
                        wv.reload()
                    }
                }
            }
        }
    }

    /**
     * Shows a validated notification target. A loaded deck handles it in place via `__swipedeckOpen`
     * (preserving trust and unsent drafts); while loading or offline it stays queued until the main
     * frame finishes cleanly so Retry does not lose it.
     */
    private fun openTarget(open: OpenTarget.IntentOpen): Boolean {
        val serverUrl = activeServerUrl ?: return false
        if (open.target.buildUrl(serverUrl) == null) return false
        healthCheckSeq.incrementAndGet()
        setupStatus = SetupStatus.Idle
        showQrScanner = false
        showSetup = false
        val hadError = offlineError != null
        offlineError = null
        val current = webView
        if (current == null) {
            pendingOpenTarget = open
            return true
        }
        if (hadError || lastLoadedUrl != serverUrl || !OriginGuard.isSameOrigin(current.url, serverUrl)) {
            pendingOpenTarget = open
            lastLoadedUrl = serverUrl
            waitingForFrame = true
            SwipedeckWebView.resetMainFrameFailure(current)
            current.loadUrl(serverUrl)
            return true
        }
        if (waitingForFrame) {
            pendingOpenTarget = open
            return true
        }
        pendingOpenTarget = null
        deliverOpenTargetToWebView(current, open, serverUrl)
        return true
    }

    /** Builds and wires the production deck WebView (shared with Compose `AndroidView` and unit tests). */
    internal fun createDeckWebView(
        context: Context,
        targetUrl: String,
        webViewFactory: (Context) -> WebView = ::WebView,
    ): WebView {
        var createdRef: WebView? = null
        return SwipedeckWebView.create(
            context = context,
            voiceBridge = voiceBridge,
            configuredServerUrlProvider = { activeServerUrl },
            mediaBridge = mediaBridge,
            webViewFactory = webViewFactory,
            callbacks = WebViewCallbacks(
                onShowFileChooser = ::launchFileChooser,
                onShowCustomView = { customView, customCallback ->
                    if (createdRef != null && webView === createdRef && !isFinishing && !isDestroyed) {
                        fullscreenController.onShowCustomView(customView, customCallback)
                    } else {
                        customCallback?.onCustomViewHidden()
                    }
                },
                onHideCustomView = {
                    if (::fullscreenController.isInitialized) {
                        fullscreenController.onHideCustomView()
                    }
                },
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
                        waitingForFrame = false
                    }
                },
                onMainFramePageFinished = { view, url, succeeded ->
                    if (createdRef != null && webView === createdRef) {
                        onMainFramePageFinished(view, url, succeeded)
                    }
                },
                onThemeDetected = { isDark, hex ->
                    if (createdRef != null && webView === createdRef) {
                        useDeckColor(isDark, hex)
                    }
                },
            ),
        ).also { created ->
            createdRef = created
            webView = created
            lastLoadedUrl = targetUrl
            offlineError = null
            waitingForFrame = true
            // Load the base deck URL; pendingOpenTarget is delivered via __swipedeckOpen
            // once onMainFramePageFinished succeeds (retaining it across offline Retry).
            SwipedeckWebView.resetMainFrameFailure(created)
            created.loadUrl(targetUrl)
        }
    }

    /** Delivers a queued cold-start/retry target once the main frame has loaded cleanly on the configured origin. */
    internal fun onMainFramePageFinished(view: WebView, url: String?, succeeded: Boolean) {
        if (!succeeded || webView !== view || isFinishing || isDestroyed) return
        val serverUrl = activeServerUrl ?: return
        if (!OriginGuard.isSameOrigin(url, serverUrl)) return
        val open = pendingOpenTarget ?: return
        pendingOpenTarget = null
        deliverOpenTargetToWebView(view, open, serverUrl, fromColdLoad = true)
    }

    private fun deliverOpenTargetToWebView(
        view: WebView,
        open: OpenTarget.IntentOpen,
        serverUrl: String,
        fromColdLoad: Boolean = false,
    ) {
        val fallbackUrl = open.target.buildUrl(serverUrl) ?: return
        val quoted = JSONObject.quote(open.target.webPath())
        val trustedLit = if (open.trusted) "true" else "false"
        val script = "(function(){try{return typeof window.__swipedeckOpen==='function'" +
            "&&window.__swipedeckOpen($quoted,$trustedLit)===true}catch(e){return false}})()"
        view.evaluateJavascript(script) { handled ->
            if (handled == "true" || webView !== view || isFinishing || isDestroyed) {
                return@evaluateJavascript
            }
            if (!::mediaBridge.isInitialized || !mediaBridge.pageAwaitsResult()) {
                if (open.target.isAggregate) {
                    if (!fromColdLoad) {
                        SwipedeckWebView.resetMainFrameFailure(view)
                        view.reload()
                    }
                } else {
                    view.loadUrl(fallbackUrl)
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        inFront = true
        val recoveredPermission = SwipedeckNotifications.onAppForegrounded(applicationContext)
        webView?.onResume()
        refreshNotificationUiState()
        if (recoveredPermission && notificationsEnabled) {
            SwipedeckNotifications.syncBackgroundMonitoring(
                applicationContext,
                triggerImmediateCheck = false,
            )
        }
        deliverNotificationState()
        showWaitingToasts()
        // After `onNewIntent`, which has to know what was not seen yet.
        if (::mediaBridge.isInitialized) mediaBridge.onInFront()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && inFront) {
            val recoveredPermission = SwipedeckNotifications.onAppForegrounded(applicationContext)
            refreshNotificationUiState()
            if (recoveredPermission && notificationsEnabled) {
                SwipedeckNotifications.syncBackgroundMonitoring(
                    applicationContext,
                    triggerImmediateCheck = false,
                )
            }
            deliverNotificationState()
        }
    }

    override fun onPause() {
        inFront = false
        val deckVisible = !showSetup &&
            !showQrScanner &&
            offlineError == null &&
            !waitingForFrame &&
            activeServerUrl != null
        SwipedeckNotifications.onAppBackgrounded(applicationContext, deckVisible = deckVisible)
        webView?.onPause()
        super.onPause()
    }

    private fun showWaitingToasts() {
        waitingToasts.forEach { (text, length) -> Toast.makeText(applicationContext, text, length).show() }
        waitingToasts.clear()
    }

    override fun onDestroy() {
        // Better said over another app than not at all.
        showWaitingToasts()
        healthCheckSeq.incrementAndGet()
        ioExecutor.shutdownNow()
        if (::mediaBridge.isInitialized) {
            mediaBridge.shutdown()
        }
        if (::fullscreenController.isInitialized) {
            fullscreenController.destroy()
        }
        webView?.let { releaseWebView(it) }
        pendingFileChooser.cancel()
        super.onDestroy()
    }

    private fun refreshNotificationUiState() {
        if (!::notificationPrefs.isInitialized) return
        notificationsEnabled = notificationPrefs.isNotificationsEnabled()
        liveMonitorEnabled = notificationPrefs.isLiveMonitorEnabled()
        if (notificationPermissionDenied && SwipedeckNotifications.hasEffectiveNotificationPermission(applicationContext)) {
            notificationPermissionDenied = false
        }
    }

    internal fun buildNotificationStateJson(): String {
        val effectivePermission = SwipedeckNotifications.hasEffectiveNotificationPermission(applicationContext)
        val enabled = notificationPrefs.isNotificationsEnabled() && effectivePermission
        val live = enabled && notificationPrefs.isLiveMonitorEnabled()
        val permission = when {
            effectivePermission -> "granted"
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                !SwipedeckNotifications.hasNotificationPermission(applicationContext) -> {
                val canPrompt = !notificationPrefs.hasRequestedNotificationPermission() ||
                    shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)
                if (canPrompt && !notificationPermissionDenied) "default" else "denied"
            }
            else -> "denied"
        }
        return JSONObject()
            .put("enabled", enabled)
            .put("live", live)
            .put("permission", permission)
            .put("canOpenOsSettings", true)
            .toString()
    }

    private fun deliverNotificationState(force: Boolean = false) {
        if (!::voiceBridge.isInitialized || !::notificationPrefs.isInitialized) return
        val json = buildNotificationStateJson()
        if (!force && json == lastDeliveredNotificationState) return
        lastDeliveredNotificationState = json
        voiceBridge.deliverNotificationState(json)
    }

    private fun launchOsNotificationSettings() {
        val appNotifyIntent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
            putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
        }
        val appDetailsIntent = Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.fromParts("package", packageName, null),
        )
        val launched = runCatching {
            startActivity(appNotifyIntent)
            true
        }.getOrElse {
            runCatching {
                startActivity(appDetailsIntent)
                true
            }.getOrDefault(false)
        }
        if (!launched) {
            healthCheckSeq.incrementAndGet()
            setupUrlInput = activeServerUrl.orEmpty()
            setupStatus = SetupStatus.Idle
            showQrScanner = false
            showSetup = true
        }
    }

    private fun handleNotificationsToggle(enabled: Boolean) {
        if (!enabled) {
            notificationPermissionDenied = false
            applyNotificationsEnabled(false)
            deliverNotificationState(force = true)
            return
        }

        if (SwipedeckNotifications.hasEffectiveNotificationPermission(applicationContext)) {
            notificationPermissionDenied = false
            applyNotificationsEnabled(true)
            deliverNotificationState(force = true)
            return
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !SwipedeckNotifications.hasNotificationPermission(applicationContext)
        ) {
            val canPrompt = !notificationPrefs.hasRequestedNotificationPermission() ||
                shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)
            if (canPrompt) {
                notificationPrefs.setRequestedNotificationPermission(true)
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                return
            }
        }

        notificationPermissionDenied = true
        applyNotificationsEnabled(false)
        deliverNotificationState(force = true)
    }

    private fun applyNotificationsEnabled(enabled: Boolean) {
        SwipedeckNotifications.applyNotificationsEnabled(applicationContext, enabled)
        notificationsEnabled = notificationPrefs.isNotificationsEnabled()
        liveMonitorEnabled = notificationPrefs.isLiveMonitorEnabled()
    }

    private fun handleLiveMonitorToggle(enabled: Boolean) {
        if (!notificationsEnabled || !SwipedeckNotifications.hasEffectiveNotificationPermission(applicationContext)) {
            deliverNotificationState(force = true)
            return
        }
        notificationPrefs.setLiveMonitorEnabled(enabled)
        liveMonitorEnabled = notificationPrefs.isLiveMonitorEnabled()
        SwipedeckNotifications.syncBackgroundMonitoring(
            applicationContext,
            triggerImmediateCheck = false,
        )
        deliverNotificationState(force = true)
    }

    private fun releaseWebView(view: WebView) {
        pendingFileChooser.cancel(forOwner = view)
        if (::mediaBridge.isInitialized) {
            mediaBridge.cancelPendingForWebView(view)
        }
        if (webView === view && ::fullscreenController.isInitialized) {
            fullscreenController.onHideCustomView()
        }
        if (destroyedWebViews.add(view)) {
            view.stopLoading()
            view.removeJavascriptInterface(AndroidVoiceBridge.JS_INTERFACE_NAME)
            view.removeJavascriptInterface(AndroidMediaBridge.JS_INTERFACE_NAME)
            view.setDownloadListener(null)
            view.destroy()
        }
        if (webView === view) {
            webView = null
            lastLoadedUrl = null
        }
    }

    internal fun verifyAndConnect(rawInput: String) {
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
                        val previousUrl = configStore.getEffectiveUrl()
                        configStore.saveUrl(result.normalizedUrl)
                        if (previousUrl != null && previousUrl != result.normalizedUrl) {
                            SwipedeckNotifications.onServerUrlChanged(applicationContext)
                        }
                        activeServerUrl = result.normalizedUrl
                        setupUrlInput = result.normalizedUrl
                        pendingOpenTarget = null
                        offlineError = null
                        lastLoadedUrl = null
                        setupStatus = SetupStatus.Idle
                        showSetup = false
                        deliverNotificationState()
                        SwipedeckNotifications.syncBackgroundMonitoring(
                            applicationContext,
                            triggerImmediateCheck = notificationsEnabled,
                        )
                        PendingCheckWorker.enqueueImmediate(applicationContext)
                        SwipedeckWidgetProvider.updateAllWidgets(applicationContext)
                    }
                    is HealthCheckResult.Unhealthy -> {
                        setupStatus = SetupStatus.Error(result.message)
                    }
                }
            }
        }
    }

    /** The screen may be closed under the picker, and only the page knows the language it is shown in. */
    private fun rememberPageLanguage() {
        webView?.evaluateJavascript("document.documentElement.lang") { configStore.saveLanguage(it.orEmpty().trim('"')) }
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

    private fun useDeckColor(dark: Boolean, hex: String?) {
        isDarkChrome = dark
        chromeCanvasColor = parseHexColor(hex)
        configStore.saveCanvas(dark, hex)
        applySystemBarAppearance(dark)
    }

    private fun parseHexColor(hex: String?): Color? {
        if (hex.isNullOrBlank()) return null
        return runCatching { Color(AndroidColor.parseColor(hex)) }.getOrNull()
    }

    companion object {
        const val ACTION_OPEN_SETUP = "com.ximanuki.swipedeck.ACTION_OPEN_SETUP"
        const val EXTRA_OPEN_SETUP = "com.ximanuki.swipedeck.EXTRA_OPEN_SETUP"
        const val EXTRA_REFRESH_WEBVIEW = "com.ximanuki.swipedeck.EXTRA_REFRESH_WEBVIEW"
        private const val STATE_PICKER_OPENED_AT = "pickerOpenedAt"
    }
}
