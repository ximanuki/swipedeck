package com.ximanuki.swipedeck

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.database.Cursor
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.annotation.StringRes
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

data class PendingSaveRequest(
    val requestId: String?,
    val owner: WebView,
    val validatedUrl: String,
    val configuredServerUrl: String,
    val suggestedName: String,
    val mime: String,
)

sealed class FetchMediaResult {
    data class Success(val bytesWritten: Long, val contentType: String?) : FetchMediaResult()
    data class Error(val code: String) : FetchMediaResult()
    data object Cancelled : FetchMediaResult()
}

/**
 * Origin-checked `@JavascriptInterface` bridge exposed as `window.SwipedeckMedia`.
 *
 * Capabilities:
 * - `saveMedia(requestId, url, suggestedName, mime)`: saves an authenticated same-origin
 *   SWIPEDECK media file to a user-chosen destination via Android SAF (`ACTION_CREATE_DOCUMENT`).
 *   The user may pick a file that already exists, so the destination is opened only once every byte
 *   has arrived and its present content is set aside: a write that fails puts that content back.
 *   Clean-up deletes nothing but the file the picker has just created.
 * - `shareMedia(requestId, url, suggestedName, mime)`: downloads an authenticated same-origin
 *   SWIPEDECK media file into `cacheDir/shared_media/` and shares it via `FileProvider`
 *   (`content://...fileprovider/...`, never `file://`) + `Intent.ACTION_SEND` chooser.
 * - `handleDownloadListener(...)`: routes WebView `<a download>` triggers (chat attachment chips,
 *   text previews) through the exact same origin/path validation and `ACTION_CREATE_DOCUMENT` flow.
 *
 * Security invariants:
 * - Every call checks `OriginGuard.isSameOrigin(webView.url, configuredServerUrl)` on the main thread.
 * - Only canonical media paths ([ALLOWED_MEDIA_PREFIXES], the same routes as `src/shared/media-download.ts`)
 *   with a single clean segment (no traversal or encoded traversal) are allowed.
 * - HTTP redirects are followed manually with `instanceFollowRedirects = false`; every redirect hop
 *   must pass both `OriginGuard.isSameOrigin` and the allowed-path check before any Cookie is sent.
 *
 * Every request with a valid id gets an answer while its page is alive: a request the origin check
 * refuses does nothing and is answered with the fixed `error` / `origin-mismatch`, never with a file name.
 */
class AndroidMediaBridge(
    private val context: Context,
    private val webViewProvider: () -> WebView?,
    private val configuredServerUrlProvider: () -> String?,
    private val onLaunchCreateDocument: (Intent) -> Boolean,
    private val onLaunchShareChooser: (Intent) -> Boolean,
    /** A saved file's name, or `null` with the failure code. */
    private val onDownloadListenerFeedback: (savedName: String?, errorCode: String) -> Unit = { _, _ -> },
    private val cookieProvider: (String) -> String? = { url ->
        runCatching { CookieManager.getInstance().getCookie(url) }.getOrNull()
    },
    private val connectionFactory: (URL) -> HttpURLConnection = { url ->
        url.openConnection() as HttpURLConnection
    },
    private val ioExecutor: ExecutorService = Executors.newSingleThreadExecutor(),
    private val mainHandler: Handler = Handler(Looper.getMainLooper()),
    /** Bytes that fit where the picked document lives, or `null` when that cannot be known. */
    private val roomFor: (Uri) -> Long? = { uri -> localRoomFor(context, uri) },
    /** Whether the app's screen is in front (resumed). Asked on the main thread. */
    private val isInFront: () -> Boolean = { true },
) {

    private val destroyed = AtomicBoolean(false)
    private var pendingSave: PendingSaveRequest? = null

    /** A share whose file is here and whose sheet has not been opened. */
    private class ReadyShare(
        val requestId: String,
        val owner: WebView,
        val configuredServerUrl: String,
        val dir: File,
        val chooser: Intent,
        val name: String,
    )

    // The three below belong to the main thread.

    /** Requests taken and not answered yet, a save that waits for its folder picker included. */
    private val unanswered = mutableMapOf<String, WebView>()
    private var answeredOutOfSight = false

    /** Shares that wait for the app to be in front again. */
    private val waitingShares = ArrayDeque<ReadyShare>()

    /**
     * When the open folder picker was launched. The activity keeps it across a restart: a picked
     * document that is empty and newer than this was created by the picker, anything else was not.
     */
    var pickerOpenedAt: Long? = null

    init {
        runOnIo(onFailure = {}) { sweepSaveTemps(File(context.cacheDir, SAVE_TEMP_SUBDIR)) }
    }

    @JavascriptInterface
    fun saveMedia(requestId: String?, url: String?, suggestedName: String?, mime: String?) {
        val safeReqId = requestId?.trim()
        if (safeReqId == null || !isValidRequestId(safeReqId)) return
        runIfSameOrigin(onRefused = { answerRefused(it, safeReqId) }) { webView, configured ->
            val validatedUrl = validateMediaUrl(url, configured)
            if (validatedUrl == null) {
                deliverCallback(safeReqId, STATUS_ERROR, "invalid-url")
                return@runIfSameOrigin
            }
            val safeMime = sanitizeMimeType(mime, suggestedName)
            val safeName = sanitizeFileName(suggestedName, safeMime)
            unanswered[safeReqId] = webView
            beginCreateDocumentSave(
                PendingSaveRequest(
                    requestId = safeReqId,
                    owner = webView,
                    validatedUrl = validatedUrl,
                    configuredServerUrl = configured,
                    suggestedName = safeName,
                    mime = safeMime,
                ),
            )
        }
    }

    @JavascriptInterface
    fun shareMedia(requestId: String?, url: String?, suggestedName: String?, mime: String?) {
        val safeReqId = requestId?.trim()
        if (safeReqId == null || !isValidRequestId(safeReqId)) return
        runIfSameOrigin(onRefused = { answerRefused(it, safeReqId) }) { webView, configured ->
            val validatedUrl = validateMediaUrl(url, configured)
            if (validatedUrl == null) {
                deliverCallback(safeReqId, STATUS_ERROR, "invalid-url")
                return@runIfSameOrigin
            }
            val safeMime = sanitizeMimeType(mime, suggestedName)
            val safeName = sanitizeFileName(suggestedName, safeMime)
            unanswered[safeReqId] = webView
            executeShare(safeReqId, webView, validatedUrl, configured, safeName, safeMime)
        }
    }

    /**
     * Routes WebView `DownloadListener` events (e.g. chat attachment chips or text preview downloads)
     * through the same strict same-origin/path validation and Android SAF `ACTION_CREATE_DOCUMENT` picker.
     */
    fun handleDownloadListener(url: String?, contentDisposition: String?, mimeType: String?) {
        runIfSameOrigin(onRefused = { onDownloadListenerFeedback(null, CODE_ORIGIN_MISMATCH) }) { webView, configured ->
            val validatedUrl = validateMediaUrl(url, configured)
            if (validatedUrl == null) {
                onDownloadListenerFeedback(null, "invalid-url")
                return@runIfSameOrigin
            }
            val parsedName = parseContentDispositionFilename(contentDisposition, mimeType)
            val fallbackName = parsedName ?: guessNameFromUrl(validatedUrl)
            val safeMime = sanitizeMimeType(mimeType, fallbackName)
            val safeName = sanitizeFileName(fallbackName, safeMime)
            beginCreateDocumentSave(
                PendingSaveRequest(
                    requestId = null,
                    owner = webView,
                    validatedUrl = validatedUrl,
                    configuredServerUrl = configured,
                    suggestedName = safeName,
                    mime = safeMime,
                ),
            )
        }
    }

    private fun beginCreateDocumentSave(request: PendingSaveRequest) {
        // A picker's result does not say which request it belongs to, so only one is open at a time:
        // the one that is keeps its request, and this one is told at once.
        if (pickerOpenedAt != null) {
            reportFailure(request, CODE_PICKER_BUSY)
            return
        }
        pendingSave = request
        val intent = buildCreateDocumentIntent(request.suggestedName, request.mime)
        pickerOpenedAt = System.currentTimeMillis()
        val launched = runCatching { onLaunchCreateDocument(intent) }.getOrDefault(false)
        if (!launched) {
            if (pendingSave === request) pendingSave = null
            pickerOpenedAt = null
            reportFailure(request, "picker-unavailable")
        }
    }

    private fun reportFailure(request: PendingSaveRequest, code: String) {
        if (request.requestId != null) {
            deliverCallback(request.requestId, STATUS_ERROR, code)
        } else {
            postMain { if (!destroyed.get()) onDownloadListenerFeedback(null, code) }
        }
    }

    fun onCreateDocumentResult(resultCode: Int, targetUri: Uri?) {
        val openedAt = pickerOpenedAt
        val request = pendingSave
        pickerOpenedAt = null
        pendingSave = null

        if (resultCode != Activity.RESULT_OK || targetUri == null) {
            if (request?.requestId != null) {
                deliverCallback(request.requestId, STATUS_CANCELLED, "")
            }
            return
        }
        if (targetUri.scheme?.lowercase(Locale.ROOT) != "content") {
            if (request != null) reportFailure(request, "invalid-target-uri")
            return
        }

        val currentWebView = webViewProvider()
        if (request == null || destroyed.get() || currentWebView !== request.owner ||
            !OriginGuard.isSameOrigin(currentWebView.url, request.configuredServerUrl)
        ) {
            // The user did pick a place, so an unsaved file must not pass for a cancellation.
            runOnIo(onFailure = {}) { Picked(targetUri, openedAt).discardIfNew() }
            if (request != null) {
                reportFailure(request, CODE_ORIGIN_MISMATCH)
            } else if (openedAt != null) {
                // The page that asked is gone (the app was restarted under the picker).
                postMain { if (!destroyed.get()) onDownloadListenerFeedback(null, CODE_PICKER_INTERRUPTED) }
            }
            return
        }

        runOnIo(onFailure = { reportFailure(request, "executor-failed") }) {
            when (val result = receiveAndStore(request, Picked(targetUri, openedAt))) {
                is FetchMediaResult.Success -> {
                    val displayName = queryDisplayName(targetUri)?.takeIf { it.isNotBlank() }
                        ?: request.suggestedName
                    if (request.requestId != null) {
                        deliverCallback(request.requestId, STATUS_SAVED, displayName)
                    } else {
                        postMain { onDownloadListenerFeedback(displayName, "") }
                    }
                }
                is FetchMediaResult.Cancelled -> {
                    if (request.requestId != null) {
                        deliverCallback(request.requestId, STATUS_CANCELLED, "")
                    }
                }
                is FetchMediaResult.Error -> reportFailure(request, result.code)
            }
        }
    }

    /** Receives the whole file first; until then the picked document is not opened, let alone emptied. */
    private fun receiveAndStore(request: PendingSaveRequest, picked: Picked): FetchMediaResult {
        var temp: File? = null
        try {
            val received = try {
                val file = newSaveTemp().also { temp = it }
                fetchMediaToStream(
                    rawUrl = request.validatedUrl,
                    configuredServerUrl = request.configuredServerUrl,
                    outputStreamProvider = { FileOutputStream(file) },
                    cookieProvider = cookieProvider,
                    isCancelled = { destroyed.get() },
                    connectionFactory = connectionFactory,
                )
            } catch (e: IOException) {
                FetchMediaResult.Error(destinationCode(e))
            }
            val file = temp
            if (received !is FetchMediaResult.Success || file == null || destroyed.get()) {
                picked.discardIfNew()
                return when {
                    received is FetchMediaResult.Success -> FetchMediaResult.Cancelled
                    // It was the app's own temporary file that failed, not the place the user picked.
                    received == FetchMediaResult.Error(CODE_DESTINATION) -> FetchMediaResult.Error(CODE_CACHE)
                    else -> received
                }
            }

            // From here on it runs to the end even if the screen closes: half a file helps nobody. A
            // restarted screen has a bridge of its own, whose save of the same document waits here.
            val failure = synchronized(storeLock) { replaceContent(picked, file) }
            return if (failure == null) received else FetchMediaResult.Error(failure)
        } finally {
            temp?.let(::dropSaveTemp)
        }
    }

    /** Writes `source` into the picked document, or leaves the document as it was and returns why. */
    private fun replaceContent(picked: Picked, source: File): String? {
        var backup: File? = null
        try {
            val isNew = picked.isNewAndEmpty()
            try {
                // A document whose content cannot be set aside is not opened for writing at all.
                if (!isNew) copyDocument(picked.uri, newSaveTemp().also { backup = it })
                // Emptying the old file and then running out of room would lose it for nothing.
                val room = roomFor(picked.uri)
                if (room != null && room < source.length()) throw IOException(NO_SPACE_MESSAGE)
            } catch (e: Exception) {
                if (isNew) deleteDocument(picked.uri)
                return destinationCode(e)
            }
            var opened = false
            try {
                writeDocument(picked.uri, source, onOpened = { opened = true })
                return null
            } catch (e: Throwable) {
                // Its room may be what the old content needs.
                source.delete()
                // Still the file this save created, now holding part of our own data.
                val undone = (isNew && deleteDocument(picked.uri)) || !opened || restoreDocument(picked.uri, backup)
                return if (undone) destinationCode(e) else CODE_RESTORE_FAILED
            }
        } finally {
            backup?.let(::dropSaveTemp)
        }
    }

    private fun newSaveTemp(): File = synchronized(saveTemps) {
        val dir = File(context.cacheDir, SAVE_TEMP_SUBDIR).apply { mkdirs() }
        File.createTempFile("save", null, dir).also { saveTemps += it }
    }

    private fun copyDocument(uri: Uri, copy: File) {
        val input = context.contentResolver.openInputStream(uri) ?: throw FileNotFoundException("The picked document cannot be read")
        input.use { from -> copy.outputStream().use { from.copyTo(it, COPY_BUFFER_SIZE) } }
    }

    /**
     * Puts the content back that was there before (`null`: nothing), trying twice. It is written even if
     * the document still reads as before: a slow provider may only be about to store the part it was sent.
     */
    private fun restoreDocument(uri: Uri, backup: File?): Boolean {
        val resolver = context.contentResolver
        repeat(2) {
            val written = runCatching {
                val output = runCatching { resolver.openOutputStream(uri, "wt") }.getOrNull()
                    ?: resolver.openOutputStream(uri, "w")
                    ?: throw FileNotFoundException("No stream for the picked document")
                output.use {
                    emptyByHand(it)
                    backup?.inputStream()?.use { old -> old.copyTo(it, COPY_BUFFER_SIZE) }
                    it.flush()
                    it.close()
                }
            }.isSuccess
            for (check in 1..RESTORE_CHECKS) {
                // A destination that takes data but cannot be read has only its own word for it.
                if (holds(uri, backup) ?: written) return true
                // What was just written may take a moment to show.
                if (written && check < RESTORE_CHECKS) Thread.sleep(RESTORE_CHECK_GAP_MS) else break
            }
        }
        return false
    }

    /** Whether the document's content is exactly `expected` (`null`: nothing), or `null` if it cannot be read. */
    private fun holds(uri: Uri, expected: File?): Boolean? = runCatching {
        context.contentResolver.openInputStream(uri)?.use { actual ->
            (expected?.inputStream() ?: "".byteInputStream()).use { sameContent(actual, it) }
        }
    }.getOrNull()

    private fun writeDocument(target: Uri, source: File, onOpened: () -> Unit) {
        val resolver = context.contentResolver
        source.inputStream().use { input ->
            openDestinationStream(
                open = { mode -> resolver.openOutputStream(target, mode)?.also { onOpened() } },
                isEmpty = { isEmptyDocument(target) },
            ).use { output ->
                input.copyTo(output, COPY_BUFFER_SIZE)
                // Some providers report a full or lost destination only on close.
                output.flush()
                output.close()
            }
        }
    }

    private fun isEmptyDocument(uri: Uri): Boolean = runCatching {
        context.contentResolver.openInputStream(uri)?.use { it.read() == -1 }
    }.getOrNull() ?: false

    /** The document the picker returned, and the modification time it had at that moment. */
    private inner class Picked(val uri: Uri, private val openedAt: Long?) {
        private val firstTime = modificationTime()
        private val firstReadAt = System.nanoTime()

        /**
         * Whether the picker has just created it. Unknown counts as "was already there", and so does a
         * time that moves although nothing was written: that provider always answers "now".
         */
        fun isNewAndEmpty(): Boolean {
            if (openedAt == null || firstTime == null || firstTime < openedAt) return false
            // Two reads in the same instant would look alike for such a provider too.
            val sinceFirst = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - firstReadAt)
            if (sinceFirst < MIN_TIME_READ_GAP_MS) Thread.sleep(MIN_TIME_READ_GAP_MS - sinceFirst)
            return isEmptyDocument(uri) && modificationTime() == firstTime
        }

        fun discardIfNew() {
            if (isNewAndEmpty()) deleteDocument(uri)
        }

        private fun modificationTime(): Long? =
            queryColumn(uri, DocumentsContract.Document.COLUMN_LAST_MODIFIED) { getLong(it) }
    }

    private fun deleteDocument(uri: Uri): Boolean =
        runCatching { DocumentsContract.deleteDocument(context.contentResolver, uri) }.getOrDefault(false)

    private fun executeShare(
        requestId: String,
        owner: WebView,
        validatedUrl: String,
        configuredServerUrl: String,
        safeName: String,
        safeMime: String,
    ) {
        runOnIo(onFailure = { deliverCallback(requestId, STATUS_ERROR, "executor-failed") }) {
            if (destroyed.get()) return@runOnIo
            val sharedRoot = File(context.cacheDir, SHARED_MEDIA_SUBDIR)
            if (!sharedRoot.exists() && !sharedRoot.mkdirs()) {
                deliverCallback(requestId, STATUS_ERROR, CODE_CACHE)
                return@runOnIo
            }
            cleanupSharedMediaDir(sharedRoot)

            val reqDir = File(sharedRoot, requestId)
            if (!reqDir.exists() && !reqDir.mkdirs()) {
                deliverCallback(requestId, STATUS_ERROR, CODE_CACHE)
                return@runOnIo
            }
            val targetFile = File(reqDir, safeName)
            val canonicalRoot = runCatching { sharedRoot.canonicalPath }.getOrNull()
            val canonicalTarget = runCatching { targetFile.canonicalPath }.getOrNull()
            if (canonicalRoot == null || canonicalTarget == null ||
                !canonicalTarget.startsWith(canonicalRoot + File.separator)
            ) {
                reqDir.deleteRecursively()
                deliverCallback(requestId, STATUS_ERROR, "invalid-path")
                return@runOnIo
            }

            val fetchResult = fetchMediaToStream(
                rawUrl = validatedUrl,
                configuredServerUrl = configuredServerUrl,
                outputStreamProvider = { FileOutputStream(targetFile) },
                cookieProvider = cookieProvider,
                isCancelled = { destroyed.get() },
                connectionFactory = connectionFactory,
            )

            if (fetchResult !is FetchMediaResult.Success) {
                reqDir.deleteRecursively()
                when (fetchResult) {
                    is FetchMediaResult.Cancelled -> deliverCallback(requestId, STATUS_CANCELLED, "")
                    is FetchMediaResult.Error -> deliverCallback(requestId, STATUS_ERROR, fetchResult.code)
                    is FetchMediaResult.Success -> Unit
                }
                return@runOnIo
            }

            val effectiveMime = sanitizeMimeType(fetchResult.contentType ?: safeMime, safeName)
            val authority = "${context.packageName}.fileprovider"
            val contentUri = runCatching {
                FileProvider.getUriForFile(context, authority, targetFile)
            }.getOrNull()
            if (contentUri == null || contentUri.scheme?.lowercase(Locale.ROOT) != "content") {
                reqDir.deleteRecursively()
                deliverCallback(requestId, STATUS_ERROR, "fileprovider-failed")
                return@runOnIo
            }

            val chooser = buildShareChooserIntent(contentUri, safeName, effectiveMime)
            val share = ReadyShare(requestId, owner, configuredServerUrl, reqDir, chooser, safeName)
            // Android drops, without a word, a screen that an app behind another one tries to open.
            postMain { if (destroyed.get() || isInFront()) openShareSheet(share) else waitingShares.addLast(share) }
        }
    }

    /** Opens the share sheet and tells the page; `false` when no sheet was opened. Main thread. */
    private fun openShareSheet(share: ReadyShare): Boolean {
        val currentWebView = webViewProvider()
        if (destroyed.get() || currentWebView !== share.owner ||
            !OriginGuard.isSameOrigin(currentWebView.url, share.configuredServerUrl)
        ) {
            share.dir.deleteRecursively()
            deliverCallback(share.requestId, STATUS_ERROR, CODE_ORIGIN_MISMATCH)
            return false
        }
        val launched = runCatching { onLaunchShareChooser(share.chooser) }.getOrDefault(false)
        if (launched) {
            deliverCallback(share.requestId, STATUS_SHARED, share.name)
        } else {
            share.dir.deleteRecursively()
            deliverCallback(share.requestId, STATUS_ERROR, "share-launch-failed")
        }
        return launched
    }

    /**
     * The app is in front again: what was answered meanwhile is on screen now, and a share that waited
     * opens its sheet. One at a time: the next one waits until this sheet is closed.
     */
    fun onInFront() {
        answeredOutOfSight = false
        while (true) {
            val share = waitingShares.removeFirstOrNull() ?: return
            if (openShareSheet(share)) return
        }
    }

    /**
     * Whether loading the page again would lose something: the mark of a save or a share that is still
     * running, or a result that came while the app was not in front and has not been seen.
     */
    fun pageAwaitsResult(): Boolean = unanswered.isNotEmpty() || answeredOutOfSight

    fun cancelPendingForWebView(owner: WebView) {
        val current = pendingSave
        if (current != null && current.owner === owner) {
            pendingSave = null
        }
        // Its page is gone: nothing is left to wait for there.
        unanswered.values.removeAll { it === owner }
        waitingShares.filter { it.owner === owner }.forEach {
            it.dir.deleteRecursively()
            waitingShares.remove(it)
        }
    }

    fun shutdown() {
        if (destroyed.compareAndSet(false, true)) {
            pendingSave = null
            // Not shutdownNow(): waiting saves still have to clean up, and an interrupt would close a
            // half-written file. Each one sees `destroyed` and stops by itself.
            ioExecutor.shutdown()
        }
    }

    fun deliverCallback(requestId: String, status: String, detail: String = "") {
        if (destroyed.get() || !isValidRequestId(requestId)) return
        postMain {
            unanswered.remove(requestId)
            // A cancellation says nothing, so there is nothing to see.
            if (status != STATUS_CANCELLED && !isInFront()) answeredOutOfSight = true
            runIfSameOrigin(onRefused = { answerRefused(it, requestId) }) { webView, _ ->
                evaluateCallback(webView, requestId, status, detail)
            }
        }
    }

    /** The one answer that may reach another origin: the id it sent and a fixed code, nothing else. */
    private fun answerRefused(webView: WebView, requestId: String) =
        evaluateCallback(webView, requestId, STATUS_ERROR, CODE_ORIGIN_MISMATCH)

    private fun evaluateCallback(webView: WebView, requestId: String, status: String, detail: String) {
        val qId = JSONObject.quote(requestId)
        val qStatus = JSONObject.quote(status)
        val qDetail = JSONObject.quote(detail)
        webView.evaluateJavascript(
            "window.__swipedeckMediaCallback?.($qId,$qStatus,$qDetail)",
            null,
        )
    }

    /** A task that is refused or that throws is reported instead of dying silently on the worker thread. */
    private fun runOnIo(onFailure: () -> Unit, block: () -> Unit) {
        runCatching {
            ioExecutor.execute { runCatching(block).onFailure { onFailure() } }
        }.onFailure { onFailure() }
    }

    private fun postMain(block: () -> Unit) {
        if (Looper.myLooper() == mainHandler.looper) {
            block()
        } else {
            mainHandler.post(block)
        }
    }

    /** Without a WebView there is no page left to answer; every other refusal goes to `onRefused`. */
    private fun runIfSameOrigin(onRefused: (WebView) -> Unit, action: (WebView, String) -> Unit) {
        postMain {
            if (destroyed.get()) return@postMain
            val webView = webViewProvider() ?: return@postMain
            val configured = configuredServerUrlProvider()
            if (configured == null || !OriginGuard.isSameOrigin(webView.url, configured)) {
                onRefused(webView)
                return@postMain
            }
            action(webView, configured)
        }
    }

    private fun queryDisplayName(uri: Uri): String? =
        queryColumn(uri, OpenableColumns.DISPLAY_NAME) { getString(it) }

    private fun <T> queryColumn(uri: Uri, column: String, read: Cursor.(Int) -> T): T? = runCatching {
        context.contentResolver.query(uri, arrayOf(column), null, null, null)?.use { cursor ->
            val idx = cursor.getColumnIndex(column)
            if (idx >= 0 && cursor.moveToFirst() && !cursor.isNull(idx)) cursor.read(idx) else null
        }
    }.getOrNull()

    companion object {
        const val JS_INTERFACE_NAME = "SwipedeckMedia"
        const val SHARED_MEDIA_SUBDIR = "shared_media"

        /** Files being received for a save. Not one of the `FileProvider` paths, so never shared. */
        const val SAVE_TEMP_SUBDIR = "save_tmp"
        const val STATUS_SAVED = "saved"
        const val STATUS_SHARED = "shared"
        const val STATUS_CANCELLED = "cancelled"
        const val STATUS_ERROR = "error"
        const val CODE_ORIGIN_MISMATCH = "origin-mismatch"

        /** The save failed and the picked file's old content could not be put back either. */
        const val CODE_RESTORE_FAILED = "restore-failed"

        /** Another save has its folder picker open. */
        const val CODE_PICKER_BUSY = "picker-busy"

        /** The screen was restarted under the open folder picker, so the page that asked is gone. */
        const val CODE_PICKER_INTERRUPTED = "picker-interrupted"
        private const val CODE_DESTINATION = "destination-error"
        private const val CODE_NO_SPACE = "no-space"
        private const val CODE_CACHE = "cache-dir-failed"
        private const val NO_SPACE_MESSAGE = "No space left on device"

        const val MAX_MEDIA_BYTES = 100L * 1024L * 1024L
        const val CONNECT_TIMEOUT_MS = 10_000
        const val READ_TIMEOUT_MS = 30_000
        const val MAX_REDIRECTS = 3
        private const val FILENAME_MAX_LEN = 120
        private const val COPY_BUFFER_SIZE = 16 * 1024
        private const val MIN_TIME_READ_GAP_MS = 50L
        private const val RESTORE_CHECKS = 5
        private const val RESTORE_CHECK_GAP_MS = 200L

        /** The whole file's size; the same name as `DOWNLOAD_LENGTH_HEADER` in `src/shared/media-download.ts`. */
        const val DOWNLOAD_LENGTH_HEADER = "X-SwipeDeck-Length"

        /** One document is replaced, or put back, at a time, across restarted screens. */
        private val storeLock = Any()

        /** Temporary files of running saves. Guards itself; shared because a save outlives its screen. */
        private val saveTemps = mutableSetOf<File>()

        private fun dropSaveTemp(file: File) = synchronized(saveTemps) {
            file.delete()
            saveTemps -= file
        }

        /** Removes files a killed process left behind, not those of a save still running for an old screen. */
        private fun sweepSaveTemps(dir: File) = synchronized(saveTemps) {
            dir.listFiles().orEmpty().filter { it !in saveTemps }.forEach { it.deleteRecursively() }
        }

        private fun sameContent(a: InputStream, b: InputStream): Boolean {
            val left = ByteArray(COPY_BUFFER_SIZE)
            val right = ByteArray(COPY_BUFFER_SIZE)
            while (true) {
                val n = a.readFully(left)
                if (n != b.readFully(right) || !left.contentEquals(right)) return false
                if (n < left.size) return true
            }
        }

        /** Fills the buffer unless the data ends first, and clears the rest of it. */
        private fun InputStream.readFully(buffer: ByteArray): Int {
            var n = 0
            while (n < buffer.size) n += read(buffer, n, buffer.size - n).takeIf { it >= 0 } ?: break
            buffer.fill(0, n)
            return n
        }

        /** The storage providers that ship with Android: real files, cheap to open. */
        private val LOCAL_PROVIDERS = setOf(
            "com.android.externalstorage.documents",
            "com.android.providers.downloads.documents",
            "com.android.providers.media.documents",
        )

        /**
         * Keep in step with `ALLOWED_SERVER_MEDIA_PATHS` in `src/shared/media-download.ts` (a unit test
         * compares them). `/api/inbox/attachments/` is left out: it takes the agents' own token, and no
         * screen links to it (the owner sees the same files under `/api/comment/attachment/`).
         */
        val ALLOWED_MEDIA_PREFIXES = listOf(
            "/api/media/",
            "/api/history-media/",
            "/api/agent/attachment/",
            "/api/comment/attachment/",
            "/api/sandbox-media/",
        )

        private val requestIdRegex = Regex("^[A-Za-z0-9_-]{1,64}$")
        private val mediaIdSegmentRegex = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
        private val validMimeRegex = Regex("^[a-z0-9][a-z0-9.+-]{0,63}/[a-z0-9][a-z0-9.+-]{0,63}$")
        private val validExtRegex = Regex("(\\.[A-Za-z0-9]{1,8})$")
        private val cdFilenameStarRegex = Regex("(?i)filename\\*\\s*=\\s*UTF-8''([^;\\r\\n]+)")
        private val cdFilenameQuotedRegex = Regex("(?i)filename\\s*=\\s*\"([^\"\\r\\n]+)\"")
        private val cdFilenamePlainRegex = Regex("(?i)filename\\s*=\\s*([^;\\s\\r\\n]+)")

        private val mimeToExt: Map<String, String> = mapOf(
            "image/png" to ".png",
            "image/jpeg" to ".jpg",
            "image/gif" to ".gif",
            "image/webp" to ".webp",
            "image/avif" to ".avif",
            "image/svg+xml" to ".svg",
            "video/mp4" to ".mp4",
            "video/quicktime" to ".mov",
            "video/webm" to ".webm",
            "audio/mpeg" to ".mp3",
            "audio/wav" to ".wav",
            "audio/x-wav" to ".wav",
            "audio/mp4" to ".m4a",
            "audio/aac" to ".aac",
            "audio/ogg" to ".ogg",
            "audio/opus" to ".opus",
            "audio/flac" to ".flac",
            "audio/webm" to ".weba",
            "application/pdf" to ".pdf",
            "text/plain" to ".txt",
            "text/markdown" to ".md",
            "application/json" to ".json",
            "text/csv" to ".csv",
            "text/tab-separated-values" to ".tsv",
            "application/yaml" to ".yaml",
            "text/yaml" to ".yaml",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document" to ".docx",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" to ".xlsx",
            "application/vnd.openxmlformats-officedocument.presentationml.presentation" to ".pptx",
        )

        private val extToMime: Map<String, String> = mapOf(
            ".png" to "image/png",
            ".jpg" to "image/jpeg",
            ".jpeg" to "image/jpeg",
            ".gif" to "image/gif",
            ".webp" to "image/webp",
            ".avif" to "image/avif",
            ".svg" to "image/svg+xml",
            ".mp4" to "video/mp4",
            ".mov" to "video/quicktime",
            ".webm" to "video/webm",
            ".mp3" to "audio/mpeg",
            ".wav" to "audio/wav",
            ".m4a" to "audio/mp4",
            ".aac" to "audio/aac",
            ".ogg" to "audio/ogg",
            ".opus" to "audio/opus",
            ".flac" to "audio/flac",
            ".pdf" to "application/pdf",
            ".txt" to "text/plain",
            ".md" to "text/markdown",
            ".json" to "application/json",
            ".csv" to "text/csv",
            ".tsv" to "text/tab-separated-values",
            ".yaml" to "text/yaml",
            ".yml" to "text/yaml",
            ".docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ".xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ".pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        )

        fun isValidRequestId(raw: String?): Boolean {
            if (raw.isNullOrEmpty()) return false
            return requestIdRegex.matches(raw)
        }

        /**
         * Validates that `rawUrl` belongs strictly to `configuredServerUrl`'s origin and points
         * exclusively to one of the allowed SWIPEDECK media routes with zero traversal.
         * Returns the canonical absolute URL (without fragment), or `null` if rejected.
         */
        fun validateMediaUrl(rawUrl: String?, configuredServerUrl: String?): String? {
            val trimmed = rawUrl?.trim() ?: return null
            if (trimmed.isEmpty()) return null
            if (ServerUrlValidator.hasWhitespaceOrControl(trimmed)) return null
            if ('\\' in trimmed) return null

            val configuredOrigin = OriginGuard.parseOrigin(configuredServerUrl) ?: return null
            val defaultPort = if (configuredOrigin.scheme == "https") 443 else 80
            val originBase = if (configuredOrigin.port == defaultPort) {
                "${configuredOrigin.scheme}://${configuredOrigin.host}"
            } else {
                "${configuredOrigin.scheme}://${configuredOrigin.host}:${configuredOrigin.port}"
            }

            val resolved = when {
                trimmed.startsWith("//") -> return null
                trimmed.startsWith("/") -> originBase + trimmed
                else -> trimmed
            }

            if (OriginGuard.isDangerousScheme(resolved)) return null
            if (!OriginGuard.isSameOrigin(resolved, configuredServerUrl)) return null

            val withoutHash = resolved.substringBefore('#')
            val schemeSep = withoutHash.indexOf("://")
            if (schemeSep <= 0) return null
            val pathStart = withoutHash.indexOf('/', schemeSep + 3)
            val queryStart = withoutHash.indexOf('?', schemeSep + 3)
            if (pathStart < 0 || (queryStart >= 0 && pathStart > queryStart)) return null
            val pathAndQuery = withoutHash.substring(pathStart)
            val rawPath = pathAndQuery.substringBefore('?')

            val parsedUri = runCatching { URI(withoutHash) }.getOrNull() ?: return null
            val uriScheme = parsedUri.scheme?.lowercase(Locale.ROOT) ?: return null
            val uriHost = parsedUri.host?.lowercase(Locale.ROOT)?.trim('[', ']') ?: return null
            val configuredHost = configuredOrigin.host.trim('[', ']')
            val uriEffectivePort = if (parsedUri.port > 0) parsedUri.port else defaultPort
            if (uriScheme != configuredOrigin.scheme ||
                uriHost != configuredHost ||
                uriEffectivePort != configuredOrigin.port ||
                parsedUri.rawUserInfo != null ||
                parsedUri.rawPath != rawPath
            ) {
                return null
            }

            if ("//" in rawPath) return null
            val lowerPath = rawPath.lowercase(Locale.ROOT)
            if ("%2e" in lowerPath || "%252e" in lowerPath ||
                "%2f" in lowerPath || "%252f" in lowerPath ||
                "%5c" in lowerPath || "%255c" in lowerPath ||
                "%00" in lowerPath
            ) {
                return null
            }

            val segments = rawPath.split('/')
            if (segments.any { it == "." || it == ".." }) return null

            val matchedPrefix = ALLOWED_MEDIA_PREFIXES.firstOrNull { rawPath.startsWith(it) } ?: return null
            val remainder = rawPath.substring(matchedPrefix.length)
            if (remainder.isEmpty() || '/' in remainder || remainder == "." || remainder == "..") return null
            if (!mediaIdSegmentRegex.matches(remainder)) return null

            return withoutHash
        }

        fun sanitizeMimeType(rawMime: String?, fileName: String? = null): String {
            val base = rawMime?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT).orEmpty()
            if (base.isNotEmpty() && base != "application/octet-stream" && validMimeRegex.matches(base)) {
                return base
            }
            val inferred = inferMimeFromFileName(fileName)
            if (inferred != null) return inferred
            if (base == "application/octet-stream") return base
            return "application/octet-stream"
        }

        private fun inferMimeFromFileName(fileName: String?): String? {
            if (fileName.isNullOrBlank()) return null
            val dot = fileName.lastIndexOf('.')
            if (dot <= 0 || dot >= fileName.length - 1) return null
            val ext = fileName.substring(dot).lowercase(Locale.ROOT)
            return extToMime[ext]
        }

        fun sanitizeFileName(rawName: String?, mime: String? = null): String {
            val baseMime = mime?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT).orEmpty()
            val mimeExt = mimeToExt[baseMime].orEmpty()
            val raw = rawName.orEmpty()

            val leaf = raw.split('/', '\\').lastOrNull { it.isNotEmpty() }.orEmpty()
            val filtered = buildString(leaf.length) {
                for (ch in leaf) {
                    val code = ch.code
                    val isControl = code <= 0x1F || (code in 0x7F..0x9F)
                    val isBidi = code == 0x061C || code == 0x200E || code == 0x200F ||
                        (code in 0x202A..0x202E) || (code in 0x2066..0x2069)
                    when {
                        isControl || isBidi -> append(' ')
                        ch == '<' || ch == '>' || ch == ':' || ch == '"' || ch == '|' || ch == '?' || ch == '*' -> append('_')
                        else -> append(ch)
                    }
                }
            }

            // Collapse runs of whitespace without using ART-incompatible regex flags
            val collapsed = buildString(filtered.length) {
                var prevSpace = false
                for (ch in filtered) {
                    if (ch == ' ' || ch == '\t' || ch == '\u3000') {
                        if (!prevSpace) append(' ')
                        prevSpace = true
                    } else {
                        append(ch)
                        prevSpace = false
                    }
                }
            }.trim().trimStart('.').trimEnd('.').trim()

            if (collapsed.isEmpty() || collapsed == "." || collapsed == "..") {
                return if (mimeExt.isNotEmpty()) "attachment$mimeExt" else "attachment"
            }

            val extMatch = validExtRegex.find(collapsed)
            val hasValidExt = extMatch != null && extMatch.range.first > 0
            var ext = if (hasValidExt) extMatch.value else ""
            var stem = if (hasValidExt) collapsed.substring(0, extMatch.range.first) else collapsed

            if (!hasValidExt && mimeExt.isNotEmpty()) {
                ext = mimeExt
            }

            val maxStemLen = (FILENAME_MAX_LEN - ext.length).coerceAtLeast(1)
            if (stem.length > maxStemLen) {
                stem = stem.substring(0, maxStemLen)
                if (stem.isNotEmpty() && Character.isHighSurrogate(stem.last())) {
                    stem = stem.dropLast(1)
                }
            }
            stem = stem.trim().trimEnd('.').trim()
            if (stem.isEmpty()) stem = "attachment"
            return "$stem$ext"
        }

        fun parseContentDispositionFilename(contentDisposition: String?, mime: String? = null): String? {
            if (contentDisposition.isNullOrBlank()) return null
            val star = cdFilenameStarRegex.find(contentDisposition)?.groupValues?.getOrNull(1)
            if (!star.isNullOrBlank()) {
                val decoded = runCatching {
                    URLDecoder.decode(star.trim().trim('"'), StandardCharsets.UTF_8.name())
                }.getOrNull()
                if (!decoded.isNullOrBlank()) {
                    return sanitizeFileName(decoded, mime)
                }
            }
            val quoted = cdFilenameQuotedRegex.find(contentDisposition)?.groupValues?.getOrNull(1)
            if (!quoted.isNullOrBlank()) {
                return sanitizeFileName(quoted, mime)
            }
            val plain = cdFilenamePlainRegex.find(contentDisposition)?.groupValues?.getOrNull(1)
            if (!plain.isNullOrBlank()) {
                return sanitizeFileName(plain, mime)
            }
            return null
        }

        private fun guessNameFromUrl(url: String): String {
            val path = url.substringBefore('?').substringBefore('#')
            return path.substringAfterLast('/').ifBlank { "attachment" }
        }

        /**
         * The picker compares the type it is given with the device's own type for the name's extension
         * (`typeOfExtension`), and adds an extension of the given type to the name when they differ:
         * `visitors.csv` as `text/plain` became `visitors.csv.txt`. So it gets the device's own type, or
         * for an extension the device does not know `application/octet-stream`, which adds nothing.
         */
        fun buildCreateDocumentIntent(
            suggestedName: String,
            mime: String,
            typeOfExtension: (String) -> String? = { MimeTypeMap.getSingleton().getMimeTypeFromExtension(it) },
        ): Intent {
            val safeMime = sanitizeMimeType(mime, suggestedName)
            val safeName = sanitizeFileName(suggestedName, safeMime)
            val dot = safeName.lastIndexOf('.')
            return Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = if (dot < 0) safeMime
                    else typeOfExtension(safeName.substring(dot + 1).lowercase(Locale.ROOT)) ?: "application/octet-stream"
                putExtra(Intent.EXTRA_TITLE, safeName)
            }
        }

        fun buildShareChooserIntent(contentUri: Uri, fileName: String, mime: String): Intent {
            require(contentUri.scheme?.lowercase(Locale.ROOT) == "content") {
                "Share URI must use content:// FileProvider scheme"
            }
            val safeMime = sanitizeMimeType(mime, fileName)
            val safeName = sanitizeFileName(fileName, safeMime)
            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                type = safeMime
                putExtra(Intent.EXTRA_STREAM, contentUri)
                putExtra(Intent.EXTRA_TITLE, safeName)
                clipData = ClipData.newRawUri(safeName, contentUri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            return Intent.createChooser(sendIntent, safeName).apply {
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        }

        /** The short reason shown with a failure; the page maps the same codes in `media-actions.ts`. */
        @StringRes
        fun failureReasonRes(code: String): Int = when {
            code == "http-404" || code == "http-410" -> R.string.media_failed_missing
            code == "http-413" || code == "too-large" -> R.string.media_failed_too_large
            code.startsWith("http-") || code == "io-error" -> R.string.media_failed_network
            code == CODE_NO_SPACE -> R.string.media_failed_no_space
            code == CODE_RESTORE_FAILED -> R.string.media_failed_restore
            code == CODE_DESTINATION || code == "picker-unavailable" || code == "invalid-target-uri" ->
                R.string.media_failed_destination
            code == "invalid-url" || code == "redirect-blocked" || code == "cross-origin-blocked" ->
                R.string.media_failed_unsupported
            else -> R.string.media_failed_other
        }

        /**
         * Opens the picked document for writing. `"wt"` empties an existing file first, but some
         * document providers refuse that mode. They get plain `"w"`, which may leave the end of a longer
         * old file behind the new data: a real file is emptied by hand, and one that cannot be emptied is
         * accepted only if there was nothing in it.
         */
        fun openDestinationStream(open: (mode: String) -> OutputStream?, isEmpty: () -> Boolean): OutputStream {
            runCatching { open("wt") }.getOrNull()?.let { return it.also(::emptyByHand) }
            val wasEmpty = isEmpty()
            val stream = open("w") ?: throw FileNotFoundException("No stream for the picked document")
            if (!emptyByHand(stream) && !wasEmpty) {
                runCatching { stream.close() }
                throw IOException("The picked document cannot be emptied")
            }
            return stream
        }

        /** False for anything but a real file: a pipe has no position to go back to and throws. */
        private fun emptyByHand(stream: OutputStream): Boolean = stream is FileOutputStream && runCatching {
            stream.channel.position(0).truncate(0).size() == 0L
        }.getOrDefault(false)

        /** Room for a new version of a document on this device, counting what the old one gives back. */
        private fun localRoomFor(context: Context, uri: Uri): Long? {
            if (uri.authority !in LOCAL_PROVIDERS) return null
            return runCatching {
                context.contentResolver.openFileDescriptor(uri, "r")?.use { pfd: ParcelFileDescriptor ->
                    val file = Os.fstat(pfd.fileDescriptor)
                    val volume = Os.fstatvfs(pfd.fileDescriptor)
                    if (OsConstants.S_ISREG(file.st_mode)) volume.f_bavail * volume.f_frsize + file.st_size else null
                }
            }.getOrNull()
        }

        private fun destinationCode(e: Throwable): String {
            val full = generateSequence(e) { it.cause }.take(8).any {
                (it is ErrnoException && it.errno == OsConstants.ENOSPC) ||
                    it.message.orEmpty().let { m -> "ENOSPC" in m || NO_SPACE_MESSAGE in m }
            }
            return if (full) CODE_NO_SPACE else CODE_DESTINATION
        }

        /** The destination failed, not the network: the two are told apart on screen. */
        private class DestinationException(cause: Exception) : IOException(cause)

        private inline fun <T> onDestination(block: () -> T): T = try {
            block()
        } catch (e: Exception) {
            throw DestinationException(e)
        }

        fun cleanupSharedMediaDir(
            sharedDir: File,
            nowMs: Long = System.currentTimeMillis(),
            maxAgeMs: Long = 30L * 60_000L,
            maxEntries: Int = 10,
        ) {
            val children = sharedDir.listFiles()?.toList() ?: return
            val kept = mutableListOf<File>()
            for (child in children) {
                val age = nowMs - child.lastModified()
                if (age >= maxAgeMs) {
                    runCatching { child.deleteRecursively() }
                } else {
                    kept += child
                }
            }
            if (kept.size > maxEntries) {
                kept.sortedBy { it.lastModified() }
                    .take(kept.size - maxEntries)
                    .forEach { old -> runCatching { old.deleteRecursively() } }
            }
        }

        /**
         * Streams an authenticated same-origin media resource into the provided destination stream.
         * Never follows redirects automatically; validates every hop against `validateMediaUrl`
         * before sending any Cookie or establishing a connection.
         */
        fun fetchMediaToStream(
            rawUrl: String,
            configuredServerUrl: String,
            outputStreamProvider: () -> OutputStream,
            cookieProvider: (String) -> String?,
            maxBytes: Long = MAX_MEDIA_BYTES,
            connectTimeoutMs: Int = CONNECT_TIMEOUT_MS,
            readTimeoutMs: Int = READ_TIMEOUT_MS,
            isCancelled: () -> Boolean = { false },
            connectionFactory: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
        ): FetchMediaResult {
            var currentUrl = validateMediaUrl(rawUrl, configuredServerUrl)
                ?: return FetchMediaResult.Error("invalid-url")

            for (hop in 0..MAX_REDIRECTS) {
                if (isCancelled()) return FetchMediaResult.Cancelled
                if (!OriginGuard.isSameOrigin(currentUrl, configuredServerUrl)) {
                    return FetchMediaResult.Error("cross-origin-blocked")
                }

                var conn: HttpURLConnection? = null
                try {
                    val target = URL(currentUrl)
                    conn = connectionFactory(target).apply {
                        requestMethod = "GET"
                        instanceFollowRedirects = false
                        useCaches = false
                        connectTimeout = connectTimeoutMs
                        readTimeout = readTimeoutMs
                        // The file as it is: a compressed body has another length.
                        setRequestProperty("Accept-Encoding", "identity")
                        val cookie = cookieProvider(currentUrl)
                        if (!cookie.isNullOrBlank() && OriginGuard.isSameOrigin(currentUrl, configuredServerUrl)) {
                            setRequestProperty("Cookie", cookie)
                        }
                    }

                    val status = conn.responseCode
                    if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                        val location = conn.getHeaderField("Location")?.trim()
                        if (location.isNullOrEmpty() || hop >= MAX_REDIRECTS) {
                            return FetchMediaResult.Error("redirect-blocked")
                        }
                        val resolvedNext = runCatching {
                            URI(currentUrl).resolve(location).toString()
                        }.getOrNull() ?: return FetchMediaResult.Error("redirect-blocked")

                        val validatedNext = validateMediaUrl(resolvedNext, configuredServerUrl)
                            ?: return FetchMediaResult.Error("redirect-blocked")
                        currentUrl = validatedNext
                        continue
                    }

                    // Only 200 carries the whole file. A 206 is a part of it, and its Content-Length is that of the part.
                    if (status != HttpURLConnection.HTTP_OK) {
                        return FetchMediaResult.Error("http-$status")
                    }

                    val coding = conn.contentEncoding?.trim().orEmpty()
                    if (coding.isNotEmpty() && !coding.equals("identity", ignoreCase = true)) {
                        return FetchMediaResult.Error("io-error")
                    }
                    val fileLength = conn.getHeaderField(DOWNLOAD_LENGTH_HEADER)?.trim()?.toLongOrNull()?.takeIf { it >= 0 }
                        ?: conn.contentLengthLong
                    if (fileLength > maxBytes) {
                        return FetchMediaResult.Error("too-large")
                    }
                    // Without a length only a chunked body has an end of its own (one that is cut off
                    // throws below). A body that ends because the connection closed may be cut anywhere.
                    if (fileLength < 0 && !conn.getHeaderField("Transfer-Encoding")?.trim().equals("chunked", ignoreCase = true)) {
                        return FetchMediaResult.Error("io-error")
                    }

                    val contentType = conn.contentType
                    var total = 0L
                    conn.inputStream.use { input ->
                        onDestination(outputStreamProvider).use { output ->
                            val buf = ByteArray(COPY_BUFFER_SIZE)
                            while (true) {
                                if (isCancelled()) return FetchMediaResult.Cancelled
                                val n = input.read(buf)
                                if (n < 0) break
                                total += n
                                if (total > maxBytes) {
                                    return FetchMediaResult.Error("too-large")
                                }
                                onDestination { output.write(buf, 0, n) }
                            }
                            // Some providers report a full or lost destination only on close.
                            onDestination {
                                output.flush()
                                output.close()
                            }
                        }
                    }
                    // A connection that closes early can look like a normal end of the data.
                    if (fileLength >= 0 && total != fileLength) {
                        return FetchMediaResult.Error("io-error")
                    }
                    return FetchMediaResult.Success(bytesWritten = total, contentType = contentType)
                } catch (e: Exception) {
                    val code = if (e is DestinationException) destinationCode(e) else "io-error"
                    return if (isCancelled()) FetchMediaResult.Cancelled else FetchMediaResult.Error(code)
                } finally {
                    runCatching { conn?.disconnect() }
                }
            }
            return FetchMediaResult.Error("redirect-blocked")
        }
    }
}
