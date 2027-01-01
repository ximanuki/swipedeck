package com.ximanuki.swipedeck

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.PixelFormat
import android.graphics.PorterDuff
import android.net.Uri
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import java.io.File
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

enum class NormalizeFailure { UnsupportedApiLevel, TooTallToShrinkLegibly, TooLarge, Unreadable }

sealed interface NormalizeResult {
    /** [file] is set when the image was rewritten into `attach_processed/`; otherwise [uri] is the one given. */
    data class Ready(val uri: Uri, val file: File? = null) : NormalizeResult
    data class Failed(val reason: NormalizeFailure) : NormalizeResult
    data object Cancelled : NormalizeResult
}

/**
 * Turns any still image the phone offers into one the page and the server take (PNG/JPEG/WebP up to 15 MiB).
 *
 * An image that already qualifies keeps its own URI. HEIC/HEIF and larger images are rewritten as JPEG, upright
 * and without metadata. Blocking: call it off the main thread.
 *
 * shortcut: nothing is converted on Android 8.x (API 26-27), which has no `ImageDecoder`; add a second decoder
 * if people there need it.
 */
object ImageAttachmentNormalizer {

    internal const val CAMERA_DIR = "camera_captures"
    internal const val PROCESSED_DIR = "attach_processed"

    internal const val MAX_SOURCE_BYTES = 15L * 1024 * 1024
    internal const val MAX_OUTPUT_BYTES = 14_800_000L

    private const val MAX_FULL_SIZE_PIXELS = 16_777_216L
    private const val MAX_FULL_SIZE_EDGE = 16_384
    private const val FIRST_EDGE = 4096
    private const val FIRST_QUALITY = 88
    private const val SECOND_EDGE = 2048
    private const val SECOND_QUALITY = 82

    /** Text in a screenshot is no longer readable once its short side is shrunk below this. */
    private const val LEGIBLE_EDGE = 720

    private val HEIF_MIMES = setOf("image/heic", "image/heif")
    private val HEIF_EXTENSIONS = setOf(".heic", ".heif")

    fun normalize(
        context: Context,
        uri: Uri,
        mimeType: String?,
        displayName: String?,
        reportedSize: Long?,
        cancelled: AtomicBoolean,
        sdkInt: Int = Build.VERSION.SDK_INT,
    ): NormalizeResult = try {
        when {
            cancelled.get() -> NormalizeResult.Cancelled
            isReadyAsIs(context, uri, mimeType, displayName, reportedSize) -> NormalizeResult.Ready(uri)
            sdkInt < Build.VERSION_CODES.P -> NormalizeResult.Failed(NormalizeFailure.UnsupportedApiLevel)
            else -> convert(context, uri, displayName, cancelled)
        }
    } catch (_: TooTallException) {
        NormalizeResult.Failed(NormalizeFailure.TooTallToShrinkLegibly)
    } catch (_: CancelledException) {
        NormalizeResult.Cancelled
    } catch (_: Exception) {
        NormalizeResult.Failed(NormalizeFailure.Unreadable)
    } catch (_: OutOfMemoryError) {
        NormalizeResult.Failed(NormalizeFailure.Unreadable)
    }

    /** Names and types can lie (a renamed HEIC is common), so the first bytes have to agree as well. */
    private fun isReadyAsIs(context: Context, uri: Uri, mimeType: String?, displayName: String?, reportedSize: Long?): Boolean {
        if (WebFileChooser.normalizeMimeType(mimeType) in HEIF_MIMES) return false
        if (WebFileChooser.extractExtension(displayName) in HEIF_EXTENSIONS) return false
        val input = context.contentResolver.openInputStream(uri) ?: return false
        return input.use {
            val head = ByteArray(12)
            var size = 0L
            while (size < head.size) {
                val read = it.read(head, size.toInt(), head.size - size.toInt())
                if (read < 0) return false
                size += read
            }
            if (!isWebImage(head)) return false
            if (reportedSize != null && reportedSize > 0) return reportedSize <= MAX_SOURCE_BYTES
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            while (size <= MAX_SOURCE_BYTES) {
                val read = it.read(buffer)
                if (read < 0) break
                size += read
            }
            size <= MAX_SOURCE_BYTES
        }
    }

    private fun isWebImage(head: ByteArray): Boolean {
        val text = String(head, Charsets.ISO_8859_1)
        return text.startsWith("\u00FF\u00D8\u00FF") ||
            text.startsWith("\u0089PNG\r\n\u001A\n") ||
            (text.startsWith("RIFF") && text.endsWith("WEBP"))
    }

    /**
     * The size to decode at: full size while it fits in memory, otherwise within [FIRST_EDGE].
     * Null when shrinking would leave the image unreadable.
     */
    internal fun firstSize(width: Int, height: Int): Pair<Int, Int>? =
        if (width.toLong() * height <= MAX_FULL_SIZE_PIXELS && max(width, height) <= MAX_FULL_SIZE_EDGE) {
            width to height
        } else {
            fitWithin(width, height, FIRST_EDGE)
        }

    internal fun secondSize(width: Int, height: Int): Pair<Int, Int>? = fitWithin(width, height, SECOND_EDGE)

    private fun fitWithin(width: Int, height: Int, edge: Int): Pair<Int, Int>? {
        val scale = min(1.0, edge.toDouble() / max(width, height))
        val w = (width * scale).roundToInt()
        val h = (height * scale).roundToInt()
        return (w to h).takeIf { min(w, h) >= min(LEGIBLE_EDGE, min(width, height)) }
    }

    @RequiresApi(Build.VERSION_CODES.P)
    private fun convert(context: Context, uri: Uri, displayName: String?, cancelled: AtomicBoolean): NormalizeResult {
        fun checkpoint() {
            if (cancelled.get()) throw CancelledException()
        }

        var sourceWidth = 0
        var sourceHeight = 0
        val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { decoder, info, _ ->
            checkpoint()
            sourceWidth = info.size.width
            sourceHeight = info.size.height
            val (w, h) = firstSize(sourceWidth, sourceHeight) ?: throw TooTallException()
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            decoder.setTargetSize(w, h)
            // JPEG has no transparency: put white behind it, or it turns black.
            decoder.setPostProcessor { canvas ->
                canvas.drawColor(Color.WHITE, PorterDuff.Mode.DST_OVER)
                PixelFormat.OPAQUE
            }
        }
        var scaled: Bitmap? = null
        val dir = File(context.cacheDir, PROCESSED_DIR).apply { mkdirs() }
        // Never the name of an earlier result: the page may still be uploading that one.
        val name = "${safeBase(displayName)}_${UUID.randomUUID().toString().take(8)}"
        val partial = File(dir, "$name.part")
        try {
            checkpoint()
            encode(bitmap, FIRST_QUALITY, partial)
            checkpoint()
            if (partial.length() > MAX_OUTPUT_BYTES) {
                val (w, h) = secondSize(sourceWidth, sourceHeight) ?: throw TooTallException()
                scaled = Bitmap.createScaledBitmap(bitmap, w, h, true)
                checkpoint()
                encode(scaled, SECOND_QUALITY, partial)
                checkpoint()
                if (partial.length() > MAX_OUTPUT_BYTES) return NormalizeResult.Failed(NormalizeFailure.TooLarge)
            }
            val target = File(dir, "$name.jpg")
            val shared = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", target)
            check(partial.renameTo(target))
            return NormalizeResult.Ready(shared, target)
        } finally {
            partial.delete()
            scaled?.recycle()
            bitmap.recycle()
        }
    }

    private fun encode(bitmap: Bitmap, quality: Int, file: File) {
        file.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.JPEG, quality, it)) }
    }

    private fun safeBase(displayName: String?): String =
        AndroidMediaBridge.sanitizeFileName(displayName, "image/jpeg").substringBeforeLast('.')
            .take(60).trimEnd { it.isHighSurrogate() || it == ' ' }.ifEmpty { "photo" }

    /** Only when no page can still be reading these files: at a cold start, and when the WebView is torn down. */
    fun cleanCacheDirs(context: Context) {
        for (dir in listOf(CAMERA_DIR, PROCESSED_DIR)) {
            File(context.cacheDir, dir).listFiles()?.forEach { it.delete() }
        }
    }

    private class TooTallException : RuntimeException()
    private class CancelledException : RuntimeException()
}
