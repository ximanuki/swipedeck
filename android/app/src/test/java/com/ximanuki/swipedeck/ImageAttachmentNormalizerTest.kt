package com.ximanuki.swipedeck

import android.app.Application
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Real pixels go through the real decoder and encoder. The one thing this cannot run is a HEVC-coded HEIC (the
 * decoder on a development machine has no HEVC), so "HEIC" here is a JPEG or PNG with a HEIC name and type.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34])
class ImageAttachmentNormalizerTest {

    private val app: Application = ApplicationProvider.getApplicationContext()
    private val processed = File(app.cacheDir, "attach_processed")
    private val overLimit = ImageAttachmentNormalizer.MAX_SOURCE_BYTES + 1
    private lateinit var picker: AttachTestProvider

    @Before
    fun setUp() {
        picker = AttachTestProvider.install()
    }

    private fun image(
        width: Int,
        height: Int,
        format: Bitmap.CompressFormat = Bitmap.CompressFormat.PNG,
        color: Int = Color.rgb(20, 120, 200),
    ): ByteArray {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { eraseColor(color) }
        return ByteArrayOutputStream().also { bitmap.compress(format, 90, it) }.toByteArray().also { bitmap.recycle() }
    }

    private fun normalize(
        uri: Uri,
        mime: String?,
        name: String?,
        size: Long? = null,
        cancelled: AtomicBoolean = AtomicBoolean(),
        sdkInt: Int = 34,
    ) = ImageAttachmentNormalizer.normalize(app, uri, mime, name, size, cancelled, sdkInt)

    private fun converted(result: NormalizeResult): BitmapFactory.Options {
        val file = (result as NormalizeResult.Ready).file!!
        assertEquals("content", result.uri.scheme)
        assertEquals("${app.packageName}.fileprovider", result.uri.authority)
        assertTrue(file.name, file.name.endsWith(".jpg"))
        val bytes = file.readBytes()
        assertEquals(listOf(0xFF, 0xD8, 0xFF), bytes.take(3).map { it.toInt() and 0xFF })
        assertTrue(bytes.size <= ImageAttachmentNormalizer.MAX_OUTPUT_BYTES)
        assertEquals("no partial file is left", listOf(file.name), processed.list()!!.toList())
        return BitmapFactory.Options().apply {
            inJustDecodeBounds = true
            BitmapFactory.decodeFile(file.path, this)
        }
    }

    private fun assertFailed(reason: NormalizeFailure, result: NormalizeResult) {
        assertEquals(NormalizeResult.Failed(reason), result)
        assertTrue("no file is left", processed.list().orEmpty().isEmpty())
    }

    // --- the image is fine as it is ---

    @Test
    fun aSmallPngJpegOrWebpKeepsItsOwnUriOnEveryAndroidVersion() {
        val formats = listOf(
            Triple("a.png", "image/png", Bitmap.CompressFormat.PNG),
            Triple("a.jpg", "image/jpeg", Bitmap.CompressFormat.JPEG),
            Triple("a.webp", "image/webp", Bitmap.CompressFormat.WEBP_LOSSY),
        )
        for ((name, mime, format) in formats) {
            val bytes = image(40, 30, format)
            val uri = picker.add(name, mime, bytes)
            for (sdk in listOf(26, 27, 28, 36)) {
                assertEquals(name, NormalizeResult.Ready(uri), normalize(uri, mime, name, bytes.size.toLong(), sdkInt = sdk))
            }
        }
        assertTrue(processed.list().orEmpty().isEmpty())
    }

    @Test
    fun exactlyFifteenMebibytesIsStillSentAsItIs() {
        val uri = picker.add("a.png", "image/png", image(10, 10))
        assertEquals(NormalizeResult.Ready(uri), normalize(uri, "image/png", "a.png", ImageAttachmentNormalizer.MAX_SOURCE_BYTES))
    }

    @Test
    fun anUnknownSizeIsMeasured() {
        val small = picker.add("a.png", "image/png", image(10, 10))
        assertEquals(NormalizeResult.Ready(small), normalize(small, "image/png", "a.png", size = null))

        val big = picker.add("b.png", "image/png", image(900, 800) + ByteArray(overLimit.toInt()))
        converted(normalize(big, "image/png", "b.png", size = null))
    }

    // --- HEIC / HEIF ---

    @Test
    fun aHeicNameOrTypeIsConvertedToJpg() {
        val bytes = image(1200, 900, Bitmap.CompressFormat.JPEG)
        for ((name, mime) in listOf("IMG_1.HEIC" to "image/heic", "IMG_2.heif" to "application/octet-stream", "3" to "image/heif")) {
            processed.deleteRecursively()
            val result = normalize(picker.add(name, mime, bytes), mime, name, bytes.size.toLong())
            val size = converted(result)
            assertEquals(1200 to 900, size.outWidth to size.outHeight)
            assertTrue((result as NormalizeResult.Ready).file!!.name.startsWith(name.substringBefore('.') + "_"))
        }
    }

    @Test
    fun aHeicRenamedToJpgIsNotSentAsItIs() {
        val heic = byteArrayOf(0, 0, 0, 24) + "ftypheic".toByteArray() + ByteArray(200)
        val uri = picker.add("photo.jpg", "image/jpeg", heic)
        assertFailed(NormalizeFailure.UnsupportedApiLevel, normalize(uri, "image/jpeg", "photo.jpg", 212, sdkInt = 27))
    }

    // --- larger than 15 MiB ---

    @Test
    fun aLargePhotoIsShrunkToTheFirstSize() {
        val uri = picker.add("big.png", "image/png", image(5000, 4000))
        val size = converted(normalize(uri, "image/png", "big.png", overLimit))
        assertEquals(4096 to 3277, size.outWidth to size.outHeight)
    }

    @Test
    fun aTallScreenshotThatFitsInMemoryKeepsItsFullWidth() {
        val uri = picker.add("tall.png", "image/png", image(1080, 15000))
        val size = converted(normalize(uri, "image/png", "tall.png", overLimit))
        assertEquals(1080 to 15000, size.outWidth to size.outHeight)
    }

    @Test
    fun aScreenshotTooTallToStayReadableIsRefused() {
        val uri = picker.add("taller.png", "image/png", image(1080, 20000))
        assertFailed(NormalizeFailure.TooTallToShrinkLegibly, normalize(uri, "image/png", "taller.png", overLimit))
    }

    @Test
    fun aNarrowScreenshotTooTallToStayReadableIsRefused() {
        val uri = picker.add("narrow.png", "image/png", image(719, 24000))
        assertFailed(NormalizeFailure.TooTallToShrinkLegibly, normalize(uri, "image/png", "narrow.png", overLimit))
    }

    @Test
    fun theReadableLimitHoldsForBothSizes() {
        assertEquals(1080 to 15000, ImageAttachmentNormalizer.firstSize(1080, 15000))
        assertNull("16 MP, but an edge over 16384", ImageAttachmentNormalizer.firstSize(900, 16385))
        assertNull(ImageAttachmentNormalizer.firstSize(1080, 20000))
        assertNull(ImageAttachmentNormalizer.firstSize(719, 24000))
        assertEquals(4096 to 3072, ImageAttachmentNormalizer.firstSize(8160, 6120))

        assertEquals(2048 to 1536, ImageAttachmentNormalizer.secondSize(8160, 6120))
        assertNull(ImageAttachmentNormalizer.secondSize(1080, 15000))
        assertNull(ImageAttachmentNormalizer.secondSize(719, 15000))
    }

    @Test
    fun anImageStillTooHeavyIsShrunkOnceMore() {
        // Noise is what JPEG cannot make small: the first size comes out above the limit.
        val random = java.util.Random(1)
        val bitmap = Bitmap.createBitmap(4096, 4096, Bitmap.Config.ARGB_8888)
        val row = IntArray(4096)
        val extremes = intArrayOf(
            Color.BLACK, Color.WHITE, Color.RED, Color.GREEN, Color.BLUE, Color.YELLOW, Color.CYAN, Color.MAGENTA,
        )
        for (y in 0 until 4096) {
            for (x in row.indices) row[x] = extremes[random.nextInt(extremes.size)]
            bitmap.setPixels(row, 0, 4096, 0, y, 4096, 1)
        }
        val bytes = ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        bitmap.recycle()
        val size = converted(normalize(picker.add("noise.png", "image/png", bytes), "image/png", "noise.png", overLimit))
        assertEquals(2048 to 2048, size.outWidth to size.outHeight)
    }

    // --- what the picture looks like ---

    @Test
    fun transparencyBecomesWhiteNotBlack() {
        val uri = picker.add("clear.png", "image/png", image(64, 64, color = Color.TRANSPARENT))
        val file = (normalize(uri, "image/heic", "clear.heic") as NormalizeResult.Ready).file!!
        assertEquals(Color.WHITE, BitmapFactory.decodeFile(file.path).getPixel(32, 32))
    }

    @Test
    fun aPhotoTakenSidewaysComesOutUpright() {
        // EXIF orientation 6: show it turned 90 degrees clockwise.
        val exif = byteArrayOf(
            0xFF.toByte(), 0xE1.toByte(), 0, 34, 'E'.code.toByte(), 'x'.code.toByte(), 'i'.code.toByte(), 'f'.code.toByte(), 0, 0,
            'M'.code.toByte(), 'M'.code.toByte(), 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0,
        )
        val jpeg = image(1200, 800, Bitmap.CompressFormat.JPEG)
        val turned = jpeg.copyOfRange(0, 2) + exif + jpeg.copyOfRange(2, jpeg.size)
        val result = normalize(picker.add("IMG.heic", "image/heic", turned), "image/heic", "IMG.heic")
        val size = converted(result)
        assertEquals(800 to 1200, size.outWidth to size.outHeight)
        val written = (result as NormalizeResult.Ready).file!!.readBytes()
        assertTrue("no metadata goes along", "Exif" !in String(written, Charsets.ISO_8859_1))
    }

    // --- refusals ---

    @Test
    fun android8SaysItCannotConvert() {
        val bytes = image(40, 30, Bitmap.CompressFormat.JPEG)
        val heic = picker.add("a.heic", "image/heic", bytes)
        assertFailed(NormalizeFailure.UnsupportedApiLevel, normalize(heic, "image/heic", "a.heic", 100, sdkInt = 27))
        val big = picker.add("a.jpg", "image/jpeg", bytes)
        assertFailed(NormalizeFailure.UnsupportedApiLevel, normalize(big, "image/jpeg", "a.jpg", overLimit, sdkInt = 26))
    }

    @Test
    fun aBrokenFileIsRefused() {
        val uri = picker.add("a.heic", "image/heic", "not an image at all".toByteArray())
        assertFailed(NormalizeFailure.Unreadable, normalize(uri, "image/heic", "a.heic", 19))
    }

    @Test
    fun anEmptyFileIsRefused() {
        val uri = picker.add("a.jpg", "image/jpeg")
        assertFailed(NormalizeFailure.Unreadable, normalize(uri, "image/jpeg", "a.jpg", 0))
    }

    @Test
    fun aDocumentCalledAJpegIsRefused() {
        val uri = picker.add("a.jpg", "image/jpeg", "<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>".toByteArray())
        assertFailed(NormalizeFailure.Unreadable, normalize(uri, "image/jpeg", "a.jpg", 55))
    }

    @Test
    fun aFileThatIsGoneIsRefused() {
        val uri = Uri.parse("content://com.example.picker/999")
        assertFailed(NormalizeFailure.Unreadable, normalize(uri, "image/jpeg", "a.jpg", 10))
    }

    @Test
    fun cancellingLeavesNoFile() {
        val uri = picker.add("a.heic", "image/heic", image(64, 64))
        assertEquals(NormalizeResult.Cancelled, normalize(uri, "image/heic", "a.heic", cancelled = AtomicBoolean(true)))
        assertTrue(processed.list().orEmpty().isEmpty())
    }

    // --- files on disk ---

    @Test
    fun aSecondConversionNeverReplacesTheFirst() {
        val uri = picker.add("a.heic", "image/heic", image(64, 64))
        val first = normalize(uri, "image/heic", "a.heic") as NormalizeResult.Ready
        val second = normalize(uri, "image/heic", "a.heic") as NormalizeResult.Ready
        assertNotEquals(first.uri, second.uri)
        assertTrue(first.file!!.isFile && second.file!!.isFile)
    }

    @Test
    fun cleaningRemovesBothKindsOfTemporaryFileAndNothingElse() {
        val captures = File(app.cacheDir, "camera_captures").apply { mkdirs() }
        processed.mkdirs()
        val shared = File(app.cacheDir, "shared_media").apply { mkdirs() }
        for (dir in listOf(captures, processed, shared)) File(dir, "a.jpg").writeText("x")
        ImageAttachmentNormalizer.cleanCacheDirs(app)
        assertTrue(captures.list()!!.isEmpty())
        assertTrue(processed.list()!!.isEmpty())
        assertEquals(listOf("a.jpg"), shared.list()!!.toList())
    }
}
