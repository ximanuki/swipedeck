package com.ximanuki.swipedeck

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.webkit.WebChromeClient
import java.util.Locale

/**
 * Validated, normalized file-chooser specification produced from a WebView
 * `<input type="file">` request.
 */
data class FileChooserSpec(
    val allowMultiple: Boolean,
    val pickerMimeTypes: List<String>,
    val allowedMimeTypes: Set<String>,
    val allowedExtensions: Set<String>,
    /** The page asked only for types this app version does not know: offer every file, still block dangerous ones. */
    val allowUnknownTypes: Boolean = false,
)

/** What a validated request opens. */
enum class FileChooserPresentation { MULTI_ATTACH_SHEET, DIRECT_DOCUMENT_PICKER }

enum class VideoCheck { ALLOWED, UNSUPPORTED, TOO_LARGE }

/**
 * Pure policy, MIME normalization, SAF Intent construction, and result URI
 * validation for WebView `<input type="file">` requests.
 *
 * Security invariants:
 * - Only `MODE_OPEN` and `MODE_OPEN_MULTIPLE` are allowed; `isCaptureEnabled` is rejected.
 * - Strict allowlist matching the web client's attachment list (`CHAT_ATTACH_ACCEPT` in
 *   `src/shared/agent-chat.ts`): images, PDF, text, Office OpenXML, video, audio, and design files.
 * - Dangerous/active types (HTML, JS, XML, APK, executables, wildcard MIME) reject the whole request.
 * - SVG and tokens this app version does not know are left out of the picker. They must not reject the
 *   request: the web client is updated without the app, and one new extension in its list would otherwise
 *   make every "attach" button do nothing. When every token is unknown, all files are offered; dangerous
 *   ones stay blocked here, and the page and the server check type and size as for any attachment.
 * - Result URIs must use `content://` (never `file://`) and match the requested types/extensions.
 * - `application/octet-stream` is included in `EXTRA_MIME_TYPES` only when a format Android often has no
 *   type for is requested (`.md`, `.json`, `.yaml`, `.ai`, ...; so Android 14 DocumentsUI does not grey
 *   them out), and returned URIs with
 *   `application/octet-stream` or null MIME are accepted ONLY if `DISPLAY_NAME` has a safe
 *   extension in `spec.allowedExtensions`.
 */
object WebFileChooser {

    /** The web client's `CHAT_ATTACH_MAX_COUNT`. */
    internal const val MAX_MULTI_SELECT_COUNT = 6

    /** The web client's limit for one video. */
    internal const val MAX_VIDEO_BYTES = 50L * 1024 * 1024
    internal const val MIME_OCTET_STREAM = "application/octet-stream"

    private val FORBIDDEN_MIMES = setOf(
        "image/svg+xml",
        "text/html",
        "application/xhtml+xml",
        "application/javascript",
        "text/javascript",
        "application/ecmascript",
        "text/xml",
        "application/xml",
        "application/vnd.android.package-archive",
        "application/x-msdownload",
        "application/x-sh",
        "application/x-executable",
    )

    private val FORBIDDEN_EXTENSIONS = setOf(
        ".svg",
        ".svgz",
        ".html",
        ".htm",
        ".xhtml",
        ".js",
        ".mjs",
        ".cjs",
        ".xml",
        ".apk",
        ".aab",
        ".dex",
        ".jar",
        ".sh",
        ".bat",
        ".cmd",
        ".exe",
        ".msi",
        ".dmg",
        ".pkg",
    )

    private val IMAGE_WILDCARD_MIMES = listOf("image/png", "image/jpeg", "image/webp")
    private val IMAGE_WILDCARD_EXTENSIONS = listOf(".png", ".jpg", ".jpeg", ".webp")
    private val PHOTO_MIMES = IMAGE_WILDCARD_MIMES + listOf("image/heic", "image/heif")
    private val PHOTO_EXTENSIONS = IMAGE_WILDCARD_EXTENSIONS + listOf(".heic", ".heif")
    private val VIDEO_MIMES = setOf("video/mp4", "video/quicktime", "video/webm")
    private val VIDEO_EXTENSIONS = setOf(".mp4", ".mov", ".webm")
    private val SVG_TOKENS = setOf("image/svg+xml", ".svg")

    /** A format whose tokens all mean one file type. [mimes] also lists the names Android providers report. */
    private class AttachmentFormat(
        val tokens: Set<String>,
        val mimes: List<String>,
        val extensions: List<String>,
        val oftenUntyped: Boolean = false,
    )

    private val ATTACHMENT_FORMATS = listOf(
        AttachmentFormat(
            tokens = setOf("text/csv", ".csv"),
            mimes = listOf("text/csv", "text/comma-separated-values", "application/csv"),
            extensions = listOf(".csv"),
            oftenUntyped = true,
        ),
        AttachmentFormat(
            tokens = setOf("text/tab-separated-values", ".tsv"),
            mimes = listOf("text/tab-separated-values", "text/tsv"),
            extensions = listOf(".tsv"),
            oftenUntyped = true,
        ),
        AttachmentFormat(
            tokens = setOf("application/yaml", "text/yaml", ".yaml", ".yml"),
            mimes = listOf("application/yaml", "application/x-yaml", "text/yaml", "text/x-yaml"),
            extensions = listOf(".yaml", ".yml"),
            oftenUntyped = true,
        ),
        AttachmentFormat(
            tokens = setOf("application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"),
            mimes = listOf("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
            extensions = listOf(".docx"),
        ),
        AttachmentFormat(
            tokens = setOf("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xlsx"),
            mimes = listOf("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
            extensions = listOf(".xlsx"),
        ),
        AttachmentFormat(
            tokens = setOf("application/vnd.openxmlformats-officedocument.presentationml.presentation", ".pptx"),
            mimes = listOf("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
            extensions = listOf(".pptx"),
        ),
        AttachmentFormat(setOf("video/mp4", ".mp4"), listOf("video/mp4"), listOf(".mp4")),
        AttachmentFormat(setOf("video/quicktime", ".mov"), listOf("video/quicktime"), listOf(".mov")),
        AttachmentFormat(setOf("video/webm", ".webm"), listOf("video/webm"), listOf(".webm")),
        AttachmentFormat(setOf("audio/mpeg", ".mp3"), listOf("audio/mpeg", "audio/mp3"), listOf(".mp3")),
        AttachmentFormat(
            tokens = setOf("audio/mp4", ".m4a"),
            mimes = listOf("audio/mp4", "audio/x-m4a", "audio/m4a"),
            extensions = listOf(".m4a"),
        ),
        AttachmentFormat(
            tokens = setOf("audio/wav", ".wav"),
            mimes = listOf("audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"),
            extensions = listOf(".wav"),
        ),
        AttachmentFormat(
            tokens = setOf("application/postscript", ".ai"),
            mimes = listOf(
                "application/postscript",
                "application/illustrator",
                "application/vnd.adobe.illustrator",
            ),
            extensions = listOf(".ai"),
            oftenUntyped = true,
        ),
        AttachmentFormat(
            tokens = setOf("image/vnd.adobe.photoshop", ".psd"),
            mimes = listOf(
                "image/vnd.adobe.photoshop",
                "application/vnd.adobe.photoshop",
                "application/x-photoshop",
                "application/photoshop",
                "image/x-photoshop",
                "image/psd",
            ),
            extensions = listOf(".psd"),
            oftenUntyped = true,
        ),
    )

    /**
     * Parses and validates a WebView `FileChooserParams` request into a safe [FileChooserSpec].
     * Returns `null` if the mode or capture flag is unsupported, any requested accept token is unsafe,
     * or nothing but SVG is requested. SVG and unknown tokens are skipped; unknown ones alone open the
     * picker for all files.
     */
    fun parseRequest(
        mode: Int,
        acceptTypes: Array<String>?,
        isCaptureEnabled: Boolean,
    ): FileChooserSpec? {
        if (isCaptureEnabled) return null
        val allowMultiple = when (mode) {
            WebChromeClient.FileChooserParams.MODE_OPEN -> false
            WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE -> true
            else -> return null
        }

        val tokens = acceptTypes
            ?.flatMap { it.split(",") }
            ?.map { it.trim().lowercase(Locale.ROOT) }
            ?.filter { it.isNotEmpty() }
            .orEmpty()
        if (tokens.isEmpty()) return null

        val pickerMimes = LinkedHashSet<String>()
        val allowedMimes = LinkedHashSet<String>()
        val allowedExts = LinkedHashSet<String>()
        var needsOctetStreamForDocuments = false
        var hasUnknownToken = false

        for (rawToken in tokens) {
            val token = rawToken.substringBefore(';').trim()
            if (token.isEmpty()) return null
            if (token in SVG_TOKENS) continue
            if (token in FORBIDDEN_MIMES || token in FORBIDDEN_EXTENSIONS) return null

            when (token) {
                "image/*" -> {
                    pickerMimes.addAll(IMAGE_WILDCARD_MIMES)
                    allowedMimes.addAll(IMAGE_WILDCARD_MIMES)
                    allowedExts.addAll(IMAGE_WILDCARD_EXTENSIONS)
                }
                "image/png", ".png" -> {
                    pickerMimes.add("image/png")
                    allowedMimes.add("image/png")
                    allowedExts.add(".png")
                }
                "image/jpeg", "image/jpg", ".jpg", ".jpeg" -> {
                    pickerMimes.add("image/jpeg")
                    allowedMimes.add("image/jpeg")
                    allowedExts.add(".jpg")
                    allowedExts.add(".jpeg")
                }
                "image/webp", ".webp" -> {
                    pickerMimes.add("image/webp")
                    allowedMimes.add("image/webp")
                    allowedExts.add(".webp")
                }
                "image/avif", ".avif" -> {
                    pickerMimes.add("image/avif")
                    allowedMimes.add("image/avif")
                    allowedExts.add(".avif")
                }
                "application/pdf", ".pdf" -> {
                    pickerMimes.add("application/pdf")
                    allowedMimes.add("application/pdf")
                    allowedExts.add(".pdf")
                }
                "text/plain", ".txt" -> {
                    pickerMimes.add("text/plain")
                    allowedMimes.add("text/plain")
                    allowedExts.add(".txt")
                }
                "text/markdown", "text/x-markdown", ".md" -> {
                    pickerMimes.add("text/markdown")
                    pickerMimes.add("text/plain")
                    allowedMimes.add("text/markdown")
                    allowedMimes.add("text/x-markdown")
                    allowedMimes.add("text/plain")
                    allowedExts.add(".md")
                    needsOctetStreamForDocuments = true
                }
                "application/json", "text/json", ".json" -> {
                    pickerMimes.add("application/json")
                    pickerMimes.add("text/plain")
                    allowedMimes.add("application/json")
                    allowedMimes.add("text/json")
                    allowedMimes.add("text/plain")
                    allowedExts.add(".json")
                    needsOctetStreamForDocuments = true
                }
                else -> {
                    if ('*' in token) return null
                    val format = ATTACHMENT_FORMATS.firstOrNull { token in it.tokens }
                    if (format == null) {
                        hasUnknownToken = true
                        continue
                    }
                    pickerMimes.addAll(format.mimes)
                    allowedMimes.addAll(format.mimes)
                    allowedExts.addAll(format.extensions)
                    if (format.oftenUntyped) needsOctetStreamForDocuments = true
                }
            }
        }

        if (pickerMimes.isEmpty() || allowedMimes.isEmpty()) {
            if (!hasUnknownToken) return null
            return FileChooserSpec(allowMultiple, listOf("*/*"), emptySet(), emptySet(), allowUnknownTypes = true)
        }
        if (needsOctetStreamForDocuments) {
            pickerMimes.add(MIME_OCTET_STREAM)
        }

        return FileChooserSpec(
            allowMultiple = allowMultiple,
            pickerMimeTypes = pickerMimes.toList(),
            allowedMimeTypes = allowedMimes.toSet(),
            allowedExtensions = allowedExts.toSet(),
        )
    }

    /** The sheet is only for inputs that take photos, videos and documents alike; the rest keep their one tap. */
    fun presentationOf(spec: FileChooserSpec): FileChooserPresentation {
        val mimes = spec.allowedMimeTypes
        val takesEverySource = spec.allowMultiple &&
            IMAGE_WILDCARD_MIMES.any { it in mimes } &&
            VIDEO_MIMES.any { it in mimes } &&
            ("application/pdf" in mimes || "text/plain" in mimes)
        return if (takesEverySource) {
            FileChooserPresentation.MULTI_ATTACH_SHEET
        } else {
            FileChooserPresentation.DIRECT_DOCUMENT_PICKER
        }
    }

    /**
     * Builds an `ACTION_OPEN_DOCUMENT` Intent with `CATEGORY_OPENABLE`, temporary read permission,
     * normalized `EXTRA_MIME_TYPES`, and `EXTRA_ALLOW_MULTIPLE` when multi-select is requested.
     */
    fun buildOpenDocumentIntent(spec: FileChooserSpec): Intent {
        val mimeArray = spec.pickerMimeTypes.toTypedArray()
        return Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            type = if (mimeArray.size == 1) mimeArray[0] else "*/*"
            if (mimeArray.isNotEmpty()) {
                putExtra(Intent.EXTRA_MIME_TYPES, mimeArray)
            }
            if (spec.allowMultiple) {
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
        }
    }

    /**
     * Extracts selected URIs from an `ACTION_OPEN_DOCUMENT` activity result, supporting both
     * single selection (`data.data`) and multi-selection (`data.clipData`).
     */
    fun extractSelectedUris(
        resultCode: Int,
        data: Intent?,
        allowMultiple: Boolean,
        maxCount: Int = MAX_MULTI_SELECT_COUNT,
    ): List<Uri> {
        if (resultCode != Activity.RESULT_OK || data == null) return emptyList()
        val uris = LinkedHashSet<Uri>()
        data.data?.let { uris.add(it) }
        val clip = data.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let { uris.add(it) }
            }
        }
        val limit = if (allowMultiple) maxCount.coerceAtLeast(1) else 1
        return uris.take(limit)
    }

    /**
     * Validates a single returned document URI's scheme, resolved MIME type, and display name
     * against [spec].
     */
    fun isAllowedSelection(
        scheme: String?,
        mimeType: String?,
        displayName: String?,
        spec: FileChooserSpec,
    ): Boolean {
        if (!isSafeSource(scheme, mimeType, displayName)) return false
        val ext = extractExtension(displayName)
        val normalizedMime = normalizeMimeType(mimeType)

        if (spec.allowUnknownTypes) return true

        if (normalizedMime != null && normalizedMime != MIME_OCTET_STREAM) {
            return normalizedMime in spec.allowedMimeTypes
        }

        // Provider returned null/blank or application/octet-stream (common on Android for .md/.json/.yaml).
        // Permit ONLY when the file's display name carries an explicitly allowed extension.
        return ext != null && ext in spec.allowedExtensions
    }

    /** Every source goes through this: `content://` only, and never a type that can run or carry script. */
    private fun isSafeSource(scheme: String?, mimeType: String?, displayName: String?): Boolean =
        scheme.equals("content", ignoreCase = true) &&
            extractExtension(displayName) !in FORBIDDEN_EXTENSIONS &&
            normalizeMimeType(mimeType) !in FORBIDDEN_MIMES

    private fun matches(mimeType: String?, displayName: String?, mimes: Collection<String>, extensions: Collection<String>): Boolean {
        val mime = normalizeMimeType(mimeType)
        return if (mime != null && mime != MIME_OCTET_STREAM) mime in mimes else extractExtension(displayName) in extensions
    }

    /** A still photo from the camera or the photo picker. HEIC/HEIF is allowed here because it is converted to JPEG. */
    fun isAllowedPhoto(scheme: String?, mimeType: String?, displayName: String?): Boolean =
        isSafeSource(scheme, mimeType, displayName) && matches(mimeType, displayName, PHOTO_MIMES, PHOTO_EXTENSIONS)

    /** An unknown size (null or not positive) is left to the server's own check. */
    fun checkVideo(scheme: String?, mimeType: String?, displayName: String?, sizeBytes: Long?): VideoCheck = when {
        !isSafeSource(scheme, mimeType, displayName) -> VideoCheck.UNSUPPORTED
        !matches(mimeType, displayName, VIDEO_MIMES, VIDEO_EXTENSIONS) -> VideoCheck.UNSUPPORTED
        sizeBytes != null && sizeBytes > MAX_VIDEO_BYTES -> VideoCheck.TOO_LARGE
        else -> VideoCheck.ALLOWED
    }

    internal fun normalizeMimeType(rawMime: String?): String? {
        val cleaned = rawMime
            ?.substringBefore(';')
            ?.trim()
            ?.lowercase(Locale.ROOT)
            ?.takeIf { it.isNotEmpty() }
            ?: return null
        return when (cleaned) {
            "image/jpg" -> "image/jpeg"
            else -> cleaned
        }
    }

    internal fun extractExtension(displayName: String?): String? {
        val trimmed = displayName?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val leaf = trimmed.substringAfterLast('/').substringAfterLast('\\')
        val dot = leaf.lastIndexOf('.')
        if (dot <= 0 || dot == leaf.lastIndex) return null
        return leaf.substring(dot).lowercase(Locale.ROOT)
    }
}

/**
 * Single-slot lifecycle tracker for WebView `onShowFileChooser` callbacks.
 *
 * Guarantees that every accepted `filePathCallback` is settled with `onReceiveValue(...)`
 * at most once — and is automatically released with `null` on cancellation, owner mismatch,
 * WebView teardown, or an overlapping chooser request — preventing WebView input wedging.
 */
internal class PendingFileChooserSlot<Owner, Result> {
    private var callback: ((Result?) -> Unit)? = null
    var owner: Owner? = null
        private set
    var spec: FileChooserSpec? = null
        private set

    val isPending: Boolean
        get() = callback != null

    fun begin(owner: Owner, spec: FileChooserSpec, callback: (Result?) -> Unit) {
        // Release any stale prior callback so WebView never stays locked.
        cancel()
        this.owner = owner
        this.spec = spec
        this.callback = callback
    }

    fun complete(expectedOwner: Owner?, result: Result?) {
        val cb = callback ?: return
        val currentOwner = owner
        callback = null
        owner = null
        spec = null
        cb(if (expectedOwner != null && currentOwner === expectedOwner) result else null)
    }

    fun cancel(forOwner: Owner? = null) {
        if (forOwner != null && owner !== forOwner) return
        val cb = callback ?: return
        callback = null
        owner = null
        spec = null
        cb(null)
    }

    /**
     * Clears slot state WITHOUT invoking the callback.
     * Use ONLY when `onShowFileChooser` returns `false` (e.g. Activity launch threw),
     * so Chromium cleans up its own callback without duplicate-delivery exceptions.
     */
    fun abortWithoutDelivery() {
        callback = null
        owner = null
        spec = null
    }
}
