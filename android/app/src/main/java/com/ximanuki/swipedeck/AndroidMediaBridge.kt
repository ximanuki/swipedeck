package com.ximanuki.swipedeck

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.annotation.StringRes
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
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
) {

    private val destroyed = AtomicBoolean(false)
    private var pendingSave: PendingSaveRequest? = null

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
        val previous = pendingSave
        pendingSave = request
        if (previous?.requestId != null) {
            deliverCallback(previous.requestId, STATUS_CANCELLED, "")
        }
        val intent = buildCreateDocumentIntent(request.suggestedName, request.mime)
        val launched = runCatching { onLaunchCreateDocument(intent) }.getOrDefault(false)
        if (!launched) {
            if (pendingSave === request) pendingSave = null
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
        val request = pendingSave ?: return
        pendingSave = null

        val currentWebView = webViewProvider()
        if (destroyed.get() || currentWebView !== request.owner ||
            !OriginGuard.isSameOrigin(currentWebView.url, request.configuredServerUrl)
        ) {
            // The user did pick a place, so an unsaved file must not pass for a cancellation.
            if (resultCode == Activity.RESULT_OK) {
                reportFailure(request, CODE_ORIGIN_MISMATCH)
            } else if (request.requestId != null) {
                deliverCallback(request.requestId, STATUS_CANCELLED, "")
            }
            return
        }

        if (resultCode != Activity.RESULT_OK || targetUri == null) {
            if (request.requestId != null) {
                deliverCallback(request.requestId, STATUS_CANCELLED, "")
            }
            return
        }

        val scheme = targetUri.scheme?.lowercase(Locale.ROOT)
        if (scheme != "content") {
            reportFailure(request, "invalid-target-uri")
            return
        }

        runOnIo(onFailure = { reportFailure(request, "executor-failed") }) {
            val result = fetchMediaToStream(
                rawUrl = request.validatedUrl,
                configuredServerUrl = request.configuredServerUrl,
                outputStreamProvider = {
                    openDestinationStream { mode -> context.contentResolver.openOutputStream(targetUri, mode) }
                },
                cookieProvider = cookieProvider,
                isCancelled = { destroyed.get() },
                connectionFactory = connectionFactory,
            )
            when (result) {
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
                    runCatching { DocumentsContract.deleteDocument(context.contentResolver, targetUri) }
                    if (request.requestId != null) {
                        deliverCallback(request.requestId, STATUS_CANCELLED, "")
                    }
                }
                is FetchMediaResult.Error -> {
                    runCatching { DocumentsContract.deleteDocument(context.contentResolver, targetUri) }
                    reportFailure(request, result.code)
                }
            }
        }
    }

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
                deliverCallback(requestId, STATUS_ERROR, "cache-dir-failed")
                return@runOnIo
            }
            cleanupSharedMediaDir(sharedRoot)

            val reqDir = File(sharedRoot, requestId)
            if (!reqDir.exists() && !reqDir.mkdirs()) {
                deliverCallback(requestId, STATUS_ERROR, "cache-dir-failed")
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
            postMain {
                val currentWebView = webViewProvider()
                if (destroyed.get() || currentWebView !== owner ||
                    !OriginGuard.isSameOrigin(currentWebView.url, configuredServerUrl)
                ) {
                    reqDir.deleteRecursively()
                    deliverCallback(requestId, STATUS_ERROR, CODE_ORIGIN_MISMATCH)
                    return@postMain
                }
                val launched = runCatching { onLaunchShareChooser(chooser) }.getOrDefault(false)
                if (launched) {
                    deliverCallback(requestId, STATUS_SHARED, safeName)
                } else {
                    reqDir.deleteRecursively()
                    deliverCallback(requestId, STATUS_ERROR, "share-launch-failed")
                }
            }
        }
    }

    fun cancelPendingForWebView(owner: WebView) {
        val current = pendingSave
        if (current != null && current.owner === owner) {
            pendingSave = null
        }
    }

    fun shutdown() {
        if (destroyed.compareAndSet(false, true)) {
            pendingSave = null
            ioExecutor.shutdownNow()
        }
    }

    fun deliverCallback(requestId: String, status: String, detail: String = "") {
        if (destroyed.get() || !isValidRequestId(requestId)) return
        runIfSameOrigin(onRefused = { answerRefused(it, requestId) }) { webView, _ ->
            evaluateCallback(webView, requestId, status, detail)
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

    private fun queryDisplayName(uri: Uri): String? = runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0) cursor.getString(idx) else null
            } else {
                null
            }
        }
    }.getOrNull()

    companion object {
        const val JS_INTERFACE_NAME = "SwipedeckMedia"
        const val SHARED_MEDIA_SUBDIR = "shared_media"
        const val STATUS_SAVED = "saved"
        const val STATUS_SHARED = "shared"
        const val STATUS_CANCELLED = "cancelled"
        const val STATUS_ERROR = "error"
        const val CODE_ORIGIN_MISMATCH = "origin-mismatch"

        const val MAX_MEDIA_BYTES = 100L * 1024L * 1024L
        const val CONNECT_TIMEOUT_MS = 10_000
        const val READ_TIMEOUT_MS = 30_000
        const val MAX_REDIRECTS = 3
        private const val FILENAME_MAX_LEN = 120
        private const val COPY_BUFFER_SIZE = 16 * 1024

        /** Keep in step with `ALLOWED_SERVER_MEDIA_PATHS` in `src/shared/media-download.ts` (a unit test compares them). */
        val ALLOWED_MEDIA_PREFIXES = listOf(
            "/api/media/",
            "/api/history-media/",
            "/api/agent/attachment/",
            "/api/comment/attachment/",
            "/api/inbox/attachments/",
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

        fun buildCreateDocumentIntent(suggestedName: String, mime: String): Intent {
            val safeMime = sanitizeMimeType(mime, suggestedName)
            val safeName = sanitizeFileName(suggestedName, safeMime)
            return Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = safeMime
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
            code == "destination-error" || code == "picker-unavailable" || code == "invalid-target-uri" ->
                R.string.media_failed_destination
            code == "invalid-url" || code == "redirect-blocked" || code == "cross-origin-blocked" ->
                R.string.media_failed_unsupported
            else -> R.string.media_failed_other
        }

        /**
         * Opens the picked document for writing. `"wt"` empties an existing file first, but some
         * document providers refuse that mode; they get plain `"w"`, emptied by hand where the
         * stream is a real file so a longer old file leaves no tail behind.
         */
        fun openDestinationStream(open: (mode: String) -> OutputStream?): OutputStream {
            runCatching { open("wt") }.getOrNull()?.let { return it }
            val stream = open("w") ?: throw FileNotFoundException("No stream for the picked document")
            if (stream is FileOutputStream) runCatching { stream.channel.truncate(0) }
            return stream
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

                    if (status !in 200..299) {
                        return FetchMediaResult.Error("http-$status")
                    }

                    val declaredLength = conn.contentLengthLong
                    if (declaredLength > maxBytes) {
                        return FetchMediaResult.Error("too-large")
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
                    return FetchMediaResult.Success(bytesWritten = total, contentType = contentType)
                } catch (e: Exception) {
                    val code = if (e is DestinationException) "destination-error" else "io-error"
                    return if (isCancelled()) FetchMediaResult.Cancelled else FetchMediaResult.Error(code)
                } finally {
                    runCatching { conn?.disconnect() }
                }
            }
            return FetchMediaResult.Error("redirect-blocked")
        }
    }
}
