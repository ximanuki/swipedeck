package com.ximanuki.swipedeck

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.net.ConnectivityManager
import android.os.Handler
import android.os.Looper
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color as AndroidColor
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.net.Uri
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import android.webkit.ValueCallback
import android.speech.RecognizerIntent
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.annotation.StringRes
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
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.WindowInsetsControllerCompat
import com.ximanuki.swipedeck.ui.AttachOverlay
import com.ximanuki.swipedeck.ui.AttachSheetState
import com.ximanuki.swipedeck.ui.AttachSource
import com.ximanuki.swipedeck.ui.DuckieBrandMark
import com.ximanuki.swipedeck.ui.OfflineOverlay
import com.ximanuki.swipedeck.ui.QrScannerScreen
import com.ximanuki.swipedeck.ui.SetupScreen
import com.ximanuki.swipedeck.ui.SetupStatus
import com.ximanuki.swipedeck.ui.SmokedSlateDark
import com.ximanuki.swipedeck.ui.SmokedSlateLight
import com.ximanuki.swipedeck.ui.SwipedeckTheme
import org.json.JSONObject
import java.io.File
import java.util.Collections
import java.util.Locale
import java.util.WeakHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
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
    private var updateSession: UpdateSession? = null
    private var connectionGeneration = 0L

    private fun bindUpdates(view: WebView, server: String) {
        val generation = ++connectionGeneration
        updateSession?.close()
        updateSession = UpdateDistribution.attach(this, view, server,
            current = {
                generation == connectionGeneration && webView === view && activeServerUrl == server &&
                    !isDestroyed && !isFinishing && OriginGuard.isSameOrigin(view.url, server)
            },
            foreground = { inFront && !showSetup && !showQrScanner && offlineError == null },
        )
    }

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
    private var offlineError by mutableStateOf<LoadFailure?>(null)
    private lateinit var recovery: OfflineRecovery
    private var overlayOpen = false
    private val preview = BackPreview()
    private var guarding = false
    private var discardDialog: AlertDialog? = null
    private val main = Handler(Looper.getMainLooper())
    internal var waitingForFrame by mutableStateOf(true)
    private var isDarkChrome by mutableStateOf(true)
    private var chromeCanvasColor by mutableStateOf<Color?>(null)
    private var lastLoadedUrl: String? = null
    private var lastDeliveredNotificationState: String? = null

    /** Between `onResume` and `onPause`: only then may the app open a screen, or count as looked at. */
    private var inFront = false

    /** Words about a chat file's save (text and length) that came while the app was not in front. */
    private val waitingToasts = mutableListOf<Pair<String, Int>>()

    // Files the user picks or takes, for the page's `<input type="file">`.
    // No storage permissions, no file:// URIs and no persisted document grants.
    private val pendingFileChooser = PendingFileChooserSlot<WebView, Array<Uri>>()
    private var attachState by mutableStateOf<AttachSheetState>(AttachSheetState.Hidden)
    private var deckInJapanese by mutableStateOf(false)

    /** Set while another app covers this screen to answer the page. Both outlive a restart of the screen. */
    private var chooserOpenedAt: Long? = null
    private var pendingCameraFile: File? = null

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val allowMultiple = pendingFileChooser.spec?.allowMultiple ?: true
        val picked = WebFileChooser.extractSelectedUris(result.resultCode, result.data, allowMultiple, maxCount = Int.MAX_VALUE)
        onPicked(AttachSource.FILES, picked)
    }

    private val photoLauncher = registerForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(WebFileChooser.MAX_MULTI_SELECT_COUNT),
    ) { onPicked(AttachSource.PHOTOS, it) }

    private val videoLauncher = registerForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(WebFileChooser.MAX_MULTI_SELECT_COUNT),
    ) { onPicked(AttachSource.VIDEOS, it) }

    private val cameraLauncher = registerForActivityResult(ActivityResultContracts.TakePicture()) { taken ->
        val photo = pendingCameraFile?.takeIf { taken }
        onPicked(AttachSource.CAMERA, listOfNotNull(photo?.let(::shareableUri)))
    }

    private val cameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        when {
            pendingFileChooser.owner == null -> attachState = AttachSheetState.Hidden
            granted -> launchCamera()
            else -> attachState = AttachSheetState.CameraPermissionDenied
        }
    }

    private fun launchFileChooser(
        owner: WebView,
        result: ValueCallback<Array<Uri>>,
        spec: FileChooserSpec,
    ): Boolean {
        if (webView !== owner || isFinishing || isDestroyed) return false
        cancelAttach()
        pendingFileChooser.begin(owner, spec) { uris -> result.onReceiveValue(uris) }
        rememberPageLanguage()
        if (WebFileChooser.presentationOf(spec) == FileChooserPresentation.MULTI_ATTACH_SHEET) {
            attachState = AttachSheetState.Choosing(cameraAvailable = canTakePhotos())
            return true
        }
        return launchExternal { fileChooserLauncher.launch(WebFileChooser.buildOpenDocumentIntent(spec)) }
            .also { if (!it) pendingFileChooser.abortWithoutDelivery() }
    }

    private fun launchExternal(launch: () -> Unit): Boolean {
        chooserOpenedAt = System.currentTimeMillis()
        return runCatching(launch).onFailure { chooserOpenedAt = null }.isSuccess
    }

    /** Leaves the flow from any point, and always gives the page its answer. */
    private fun cancelAttach() {
        (attachState as? AttachSheetState.Processing)?.cancelled?.set(true)
        attachState = AttachSheetState.Hidden
        pendingFileChooser.cancel()
    }

    private fun canTakePhotos(): Boolean =
        packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) &&
            Intent(MediaStore.ACTION_IMAGE_CAPTURE).resolveActivity(packageManager) != null

    private fun onAttachSource(source: AttachSource) {
        if (attachState !is AttachSheetState.Choosing) return
        val spec = pendingFileChooser.spec ?: return cancelAttach()
        if (source == AttachSource.CAMERA) {
            // Declaring CAMERA (for the QR scanner) makes the camera app refuse us until it is granted.
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                launchCamera()
            } else {
                attachState = AttachSheetState.RequestingCameraPermission
                cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
            }
            return
        }
        // Before the launch: the closing sheet must not read as the user giving up.
        attachState = AttachSheetState.LaunchingExternal
        val launched = launchExternal {
            when (source) {
                AttachSource.PHOTOS -> photoLauncher.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly))
                AttachSource.VIDEOS -> videoLauncher.launch(PickVisualMediaRequest(PickVisualMedia.VideoOnly))
                else -> fileChooserLauncher.launch(WebFileChooser.buildOpenDocumentIntent(spec))
            }
        }
        if (!launched) failAttach()
    }

    private fun launchCamera() {
        attachState = AttachSheetState.LaunchingExternal
        val launched = launchExternal {
            val dir = File(cacheDir, ImageAttachmentNormalizer.CAMERA_DIR).apply { mkdirs() }
            val photo = File(dir, "photo_${System.currentTimeMillis()}.jpg")
            pendingCameraFile = photo
            cameraLauncher.launch(shareableUri(photo))
        }
        if (!launched) {
            pendingCameraFile = null
            failAttach()
        }
    }

    private fun shareableUri(file: File): Uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)

    private fun failAttach() {
        cancelAttach()
        say(AttachNotice.INTERRUPTED)
    }

    private fun openCameraSettings() {
        cancelAttach()
        runCatching {
            startActivity(
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)),
            )
        }
    }

    /** Takes what another app answered. Every way out of here settles the page's request exactly once. */
    private fun onPicked(source: AttachSource, picked: List<Uri>) {
        val restarted = pendingFileChooser.owner == null && chooserOpenedAt != null
        val photo = pendingCameraFile
        chooserOpenedAt = null
        pendingCameraFile = null
        attachState = AttachSheetState.Hidden
        val owner = pendingFileChooser.owner
        val spec = pendingFileChooser.spec
        if (picked.isEmpty() || owner == null || spec == null || !isCurrentDeck(owner)) {
            photo?.delete()
            pendingFileChooser.cancel()
            if (restarted && picked.isNotEmpty()) say(AttachNotice.INTERRUPTED)
            return
        }
        if (WebFileChooser.presentationOf(spec) == FileChooserPresentation.DIRECT_DOCUMENT_PICKER) {
            deliver(owner, prepare(source, picked, spec, photo, AtomicBoolean(), convertPhotos = false))
            return
        }

        val cancelled = AtomicBoolean()
        val startedAt = SystemClock.uptimeMillis()
        attachState = AttachSheetState.Processing(cancelled)
        main.postDelayed({
            if ((attachState as? AttachSheetState.Processing)?.cancelled === cancelled) {
                attachState = AttachSheetState.Processing(cancelled, dialogVisible = true)
            }
        }, PROCESSING_DIALOG_DELAY_MS)
        ioExecutor.execute {
            val prepared = prepare(source, picked, spec, photo, cancelled, convertPhotos = true)
            runOnUiThread { finishProcessing(owner, prepared, cancelled, startedAt) }
        }
    }

    private fun isCurrentDeck(owner: WebView) =
        owner === webView && OriginGuard.isSameOrigin(owner.url, activeServerUrl)

    private fun finishProcessing(owner: WebView, prepared: PreparedFiles, cancelled: AtomicBoolean, startedAt: Long) {
        if (cancelled.get()) {
            prepared.discard()
            return
        }
        // Once shown, the dialog stays long enough not to flash.
        val shownFor = SystemClock.uptimeMillis() - startedAt - PROCESSING_DIALOG_DELAY_MS
        if (shownFor in 0 until PROCESSING_DIALOG_MIN_MS) {
            main.postDelayed(
                { finishProcessing(owner, prepared, cancelled, startedAt) },
                PROCESSING_DIALOG_MIN_MS - shownFor,
            )
            return
        }
        attachState = AttachSheetState.Hidden
        deliver(owner, prepared)
    }

    private fun deliver(owner: WebView, prepared: PreparedFiles) {
        if (!isCurrentDeck(owner)) {
            prepared.discard()
            pendingFileChooser.cancel()
            return
        }
        if (prepared.uris.isEmpty()) {
            pendingFileChooser.cancel()
        } else {
            pendingFileChooser.complete(owner, prepared.uris.toTypedArray())
        }
        prepared.notices.forEach(::say)
    }

    /** What may go to the page, and what the user has to be told about the rest. */
    private class PreparedFiles {
        val uris = mutableListOf<Uri>()
        val notices = linkedSetOf<AttachNotice>()
        val files = mutableListOf<File>()

        fun discard() = files.forEach { it.delete() }
    }

    private enum class AttachNotice(@StringRes val ja: Int, @StringRes val en: Int) {
        CAPPED(R.string.attach_capped_ja, R.string.attach_capped_en),
        VIDEO_TOO_LARGE(R.string.attach_video_too_large_ja, R.string.attach_video_too_large_en),
        VIDEO_UNSUPPORTED(R.string.attach_video_unsupported_ja, R.string.attach_video_unsupported_en),
        UNSUPPORTED(R.string.attach_unsupported_ja, R.string.attach_unsupported_en),
        OLD_ANDROID(R.string.attach_old_android_ja, R.string.attach_old_android_en),
        TOO_TALL(R.string.attach_too_tall_ja, R.string.attach_too_tall_en),
        INTERRUPTED(R.string.attach_interrupted_ja, R.string.attach_interrupted_en),
    }

    private fun say(notice: AttachNotice) {
        waitingToasts += getString(if (deckInJapanese) notice.ja else notice.en) to Toast.LENGTH_LONG
        if (inFront) showWaitingToasts()
    }

    /** Checks, caps and converts. Runs off the main thread when [convertPhotos] is set. */
    private fun prepare(
        source: AttachSource,
        picked: List<Uri>,
        spec: FileChooserSpec,
        photo: File?,
        cancelled: AtomicBoolean,
        convertPhotos: Boolean,
    ): PreparedFiles {
        val out = PreparedFiles()
        photo?.let(out.files::add)
        // Neither the Files app nor every photo picker keeps to a limit.
        if (picked.size > WebFileChooser.MAX_MULTI_SELECT_COUNT) out.notices += AttachNotice.CAPPED
        for (uri in picked.take(WebFileChooser.MAX_MULTI_SELECT_COUNT)) {
            if (cancelled.get()) break
            val mime = runCatching { contentResolver.getType(uri) }.getOrNull()
            val (name, size) = queryNameAndSize(uri)
            val isPhoto = WebFileChooser.isAllowedPhoto(uri.scheme, mime, name)
            val refusal = when (source) {
                AttachSource.CAMERA, AttachSource.PHOTOS -> AttachNotice.UNSUPPORTED.takeUnless { isPhoto }
                AttachSource.VIDEOS -> when (WebFileChooser.checkVideo(uri.scheme, mime, name, size)) {
                    VideoCheck.ALLOWED -> null
                    VideoCheck.TOO_LARGE -> AttachNotice.VIDEO_TOO_LARGE
                    VideoCheck.UNSUPPORTED -> AttachNotice.VIDEO_UNSUPPORTED
                }
                AttachSource.FILES ->
                    AttachNotice.UNSUPPORTED.takeUnless { WebFileChooser.isAllowedSelection(uri.scheme, mime, name, spec) }
            }
            if (refusal != null) {
                out.notices += refusal
                continue
            }
            if (!convertPhotos || !isPhoto || source == AttachSource.VIDEOS) {
                out.uris += uri
                continue
            }
            when (val result = ImageAttachmentNormalizer.normalize(this, uri, mime, name, size, cancelled)) {
                is NormalizeResult.Ready -> {
                    out.uris += result.uri
                    result.file?.let(out.files::add)
                }
                is NormalizeResult.Failed -> out.notices += when (result.reason) {
                    NormalizeFailure.UnsupportedApiLevel -> AttachNotice.OLD_ANDROID
                    NormalizeFailure.TooTallToShrinkLegibly -> AttachNotice.TOO_TALL
                    NormalizeFailure.TooLarge, NormalizeFailure.Unreadable -> AttachNotice.UNSUPPORTED
                }
                NormalizeResult.Cancelled -> Unit
            }
        }
        when {
            cancelled.get() -> out.discard()
            // Only its converted copy, or nothing at all, goes to the page.
            photo != null && shareableUri(photo) !in out.uris -> photo.delete()
        }
        return out
    }

    private fun queryNameAndSize(uri: Uri): Pair<String?, Long?> = runCatching {
        val columns = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        contentResolver.query(uri, columns, null, null, null)?.use { cursor ->
            if (!cursor.moveToFirst()) return@use null
            val name = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            val size = cursor.getColumnIndex(OpenableColumns.SIZE)
            (if (name >= 0) cursor.getString(name) else null) to
                (if (size >= 0 && !cursor.isNull(size)) cursor.getLong(size) else null)
        }
    }.getOrNull() ?: (null to null)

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

    private fun destination(): BackDestination {
        val deck = webView?.takeIf { offlineError == null && !waitingForFrame }
        return backDestination(
            ::fullscreenController.isInitialized && fullscreenController.isInFullscreen,
            showQrScanner, showSetup, activeServerUrl != null, deck != null && overlayOpen,
            deck?.canGoBack() == true,
        )
    }

    private fun syncBack() {
        val enabled = destination() != BackDestination.SYSTEM
        if (backCallback.isEnabled != enabled) backCallback.isEnabled = enabled
    }

    private val backCallback = object : OnBackPressedCallback(false) {
        override fun handleOnBackStarted(backEvent: BackEventCompat) = preview.begin(destination())

        override fun handleOnBackProgressed(backEvent: BackEventCompat) {
            // Only preview the native surface. Never resize or navigate the WebView during a gesture.
            if (showSetup || showQrScanner) {
                window.decorView.alpha = 1f - 0.05f * backEvent.progress
            }
        }

        override fun handleOnBackCancelled() {
            preview.cancel()
            window.decorView.alpha = 1f
        }

        override fun handleOnBackPressed() {
            window.decorView.alpha = 1f
            when (preview.commit(destination())) {
                BackDestination.FULLSCREEN -> fullscreenController.onBackPressed()
                BackDestination.QR -> showQrScanner = false
                BackDestination.SETUP -> {
                    healthCheckSeq.incrementAndGet()
                    showSetup = false
                    setupStatus = SetupStatus.Idle
                    deliverNotificationState()
                }
                BackDestination.OVERLAY -> webView?.let { view ->
                    view.evaluateJavascript("window.__swipedeckAndroidBack?.()") { result ->
                        if (view === webView && result != "true") {
                            overlayOpen = false
                            syncBack()
                        }
                    }
                }
                BackDestination.HISTORY -> guardNavigation { webView?.goBack() }
                BackDestination.SYSTEM -> {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
                null -> Unit
            }
            syncBack()
        }
    }

    /** All routes into Setup dispose of the current AndroidView, including shortcuts. */
    private fun enterSetup() = guardNavigation {
        recovery.stop(reset = true)
        healthCheckSeq.incrementAndGet()
        setupUrlInput = activeServerUrl.orEmpty()
        setupStatus = SetupStatus.Idle
        showQrScanner = false
        showSetup = true
    }

    private fun guardNavigation(proceed: () -> Unit) {
        val view = webView
        if (view == null || showSetup) {
            proceed()
            return
        }
        if (guarding || discardDialog != null || isFinishing || isDestroyed) return
        val loaded = offlineError == null
        guarding = true
        var answered = false
        fun decide(result: String?) {
            if (answered) return
            answered = true
            guarding = false
            if (isFinishing || isDestroyed || view !== webView) return
            val nativeWork = mediaBridge.pageAwaitsResult() || mediaBridge.pickerOpenedAt != null ||
                pendingFileChooser.owner === view
            if (!confirmDiscard(result, loaded, nativeWork)) {
                proceed()
                return
            }
            val ja = configStore.lastLanguage(Locale.getDefault().language) == "ja"
            discardDialog = AlertDialog.Builder(this)
                .setTitle(if (ja) "入力を破棄しますか？" else "Discard your work?")
                .setMessage(if (ja) "下書きや添付が消え、送信や保存が中断されることがあります。"
                    else "Drafts and attachments may be lost. Sending or saving may be interrupted.")
                .setNegativeButton(if (ja) "入力に戻る" else "Return to editing", null)
                .setPositiveButton(if (ja) "破棄して進む" else "Discard and continue") { _, _ ->
                    if (webView === view && !isFinishing && !isDestroyed) proceed()
                }
                .setOnDismissListener { discardDialog = null }
                .show()
        }
        if (!loaded) return decide(null)
        // A wedged renderer must never implicitly authorize discarding a draft.
        val timeout = Runnable { decide(null) }
        main.postDelayed(timeout, 1500L)
        runCatching {
            rememberPageLanguage()
            view.evaluateJavascript("window.__swipedeckHasUnsavedInput?.()") {
                main.removeCallbacks(timeout)
                decide(it)
            }
        }.onFailure {
            main.removeCallbacks(timeout)
            decide(null)
        }
    }

    private fun recoverIfNeeded(immediate: Boolean) {
        val server = activeServerUrl ?: return
        if (inFront && !showSetup && !showQrScanner && offlineError?.transient == true) {
            recovery.start(server, immediate)
        } else {
            recovery.stop()
        }
    }

    internal fun retryFailedPage() {
        val view = webView ?: return
        val server = activeServerUrl ?: return
        if (offlineError == null || showSetup || showQrScanner || isDestroyed || isFinishing) return
        recovery.stop()
        offlineError = null
        waitingForFrame = true
        SwipedeckWebView.resetMainFrameFailure(view)
        view.loadUrl(server)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        UpdateDistribution.startup(applicationContext)
        recovery = OfflineRecovery(
            getSystemService(ConnectivityManager::class.java),
            recovered = { if (inFront) retryFailedPage() },
            failed = { offlineError = it },
        )
        configStore = ServerConfigStore(applicationContext)
        notificationPrefs = NotificationPrefsStore(applicationContext)
        deckInJapanese = configStore.lastLanguage(Locale.getDefault().language) == "ja"
        if (savedInstanceState == null) ImageAttachmentNormalizer.cleanCacheDirs(this)
        chooserOpenedAt = savedInstanceState?.getLong(STATE_CHOOSER_OPENED_AT)?.takeIf { it > 0L }
        pendingCameraFile = savedInstanceState?.getString(STATE_PENDING_CAMERA_FILE)
            ?.let { File(File(cacheDir, ImageAttachmentNormalizer.CAMERA_DIR), File(it).name) }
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
                    SwipedeckWebView.syncThemeFromDocument(wv, ::useDeckLanguage) { detectedDark, hex ->
                        if (webView === wv) {
                            useDeckColor(detectedDark, hex)
                        }
                    }
                }
            },
            onOpenSettings = ::enterSetup,
            onOverlayChanged = {
                overlayOpen = it
                syncBack()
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
            onFullscreenChanged = { syncBack() },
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
            SideEffect { syncBack() }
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
                                        bindUpdates(view, targetUrl)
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
                                    failure = currentError,
                                    japanese = configStore.lastLanguage(LocalConfiguration.current.locales[0].language) == "ja",
                                    onRetry = ::retryFailedPage,
                                    onChangeUrl = ::enterSetup,
                                )
                            }
                            AttachOverlay(
                                state = attachState,
                                japanese = deckInJapanese,
                                onPick = ::onAttachSource,
                                onDismissSheet = { if (attachState is AttachSheetState.Choosing) cancelAttach() },
                                onOpenSettings = ::openCameraSettings,
                                onCancel = ::cancelAttach,
                            )
                        }
                    }
                }
            }
        }
    }

    /** The system may restart this screen while a picker or the camera covers it. */
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (::mediaBridge.isInitialized) mediaBridge.pickerOpenedAt?.let { outState.putLong(STATE_PICKER_OPENED_AT, it) }
        chooserOpenedAt?.let { outState.putLong(STATE_CHOOSER_OPENED_AT, it) }
        pendingCameraFile?.let { outState.putString(STATE_PENDING_CAMERA_FILE, it.name) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (isOpenSetupIntent(intent)) {
            enterSetup()
            return
        }
        val open = OpenTarget.fromIntentWithTrust(intent, notificationPrefs.getOrCreateTapToken())
        if (open != null) {
            if (open.target.isAggregate && !open.trusted) return
            if (openTarget(open)) return
        }
        if (intent.getBooleanExtra(EXTRA_REFRESH_WEBVIEW, false) && activeServerUrl != null) {
            showQrScanner = false
            showSetup = false
            // A running page refreshes its own queue on foreground via the live runtime.
            if (offlineError != null) {
                retryFailedPage()
            } else if (!mediaBridge.pageAwaitsResult()) {
                webView?.evaluateJavascript(REFRESH_DECK, null)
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
        if (offlineError != null) {
            pendingOpenTarget = open
            recoverIfNeeded(immediate = true)
            return true
        }
        val current = webView
        if (current == null) {
            pendingOpenTarget = open
            return true
        }
        if (waitingForFrame) {
            pendingOpenTarget = open
            return true
        }
        if (lastLoadedUrl != serverUrl || !OriginGuard.isSameOrigin(current.url, serverUrl)) {
            guardNavigation {
                pendingOpenTarget = open
                lastLoadedUrl = serverUrl
                waitingForFrame = true
                SwipedeckWebView.resetMainFrameFailure(current)
                current.loadUrl(serverUrl)
            }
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
                onHistoryChanged = { if (webView === createdRef) syncBack() },
                onMainFrameError = { detail ->
                    if (createdRef != null && webView === createdRef) {
                        if (offlineError?.transient != false) offlineError = detail
                        recoverIfNeeded(immediate = false)
                        syncBack()
                    }
                },
                onMainFrameReady = {
                    if (createdRef != null && webView === createdRef) {
                        waitingForFrame = false
                        syncBack()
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
                onLanguageDetected = ::useDeckLanguage,
            ),
        ).also { created ->
            createdRef = created
            overlayOpen = false
            webView = created
            lastLoadedUrl = targetUrl
            offlineError = null
            waitingForFrame = true
            // Load the base deck URL; pendingOpenTarget is delivered via __swipedeckOpen
            // once onMainFramePageFinished succeeds (retaining it across offline Retry).
            SwipedeckWebView.resetMainFrameFailure(created)
            bindUpdates(created, targetUrl)
            created.loadUrl(targetUrl)
        }
    }

    /** Delivers a queued cold-start/retry target once the main frame has loaded cleanly on the configured origin. */
    internal fun onMainFramePageFinished(view: WebView, url: String?, succeeded: Boolean) {
        if (!succeeded || webView !== view || isFinishing || isDestroyed) return
        val serverUrl = activeServerUrl ?: return
        if (!OriginGuard.isSameOrigin(url, serverUrl)) return
        recovery.stop(reset = true)
        offlineError = null
        syncBack()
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
                when {
                    // An aggregate notification has no specific destination. Even on an older
                    // server, keep the current document and let foreground sync catch it up.
                    open.target.isAggregate -> if (!fromColdLoad) view.evaluateJavascript(REFRESH_DECK, null)
                    fromColdLoad -> view.loadUrl(fallbackUrl)
                    else -> guardNavigation { view.loadUrl(fallbackUrl) }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        inFront = true
        recoverIfNeeded(immediate = true)
        val recoveredPermission = SwipedeckNotifications.onAppForegrounded(applicationContext)
        webView?.onResume()
        updateSession?.resume()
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
        recovery.stop()
        backCallback.handleOnBackCancelled()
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
        main.removeCallbacksAndMessages(null)
        discardDialog?.dismiss()
        recovery.destroy()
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
            enterSetup()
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
        if (webView === view) {
            connectionGeneration++
            updateSession?.close()
            updateSession = null
        }
        if (pendingFileChooser.owner === view) cancelAttach()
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
            recovery.stop(reset = true)
            overlayOpen = false
            webView = null
            lastLoadedUrl = null
            ImageAttachmentNormalizer.cleanCacheDirs(this)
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
                        recovery.stop(reset = true)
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
        webView?.evaluateJavascript("document.documentElement.lang") { useDeckLanguage(it.orEmpty().trim('"')) }
    }

    private fun useDeckLanguage(language: String) {
        configStore.saveLanguage(language)
        deckInJapanese = configStore.lastLanguage(Locale.getDefault().language) == "ja"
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
        private const val REFRESH_DECK = "window.__swipedeckRefresh?.()"
        const val ACTION_OPEN_SETUP = "com.ximanuki.swipedeck.ACTION_OPEN_SETUP"
        const val EXTRA_OPEN_SETUP = "com.ximanuki.swipedeck.EXTRA_OPEN_SETUP"
        const val EXTRA_REFRESH_WEBVIEW = "com.ximanuki.swipedeck.EXTRA_REFRESH_WEBVIEW"
        private const val STATE_PICKER_OPENED_AT = "pickerOpenedAt"
        private const val STATE_CHOOSER_OPENED_AT = "chooserOpenedAt"
        private const val STATE_PENDING_CAMERA_FILE = "pendingCameraFile"
        private const val PROCESSING_DIALOG_DELAY_MS = 300L
        private const val PROCESSING_DIALOG_MIN_MS = 500L
    }
}
