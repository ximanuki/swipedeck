package com.ximanuki.swipedeck

import android.app.Activity
import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Bundle
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.webkit.WebView
import com.sun.net.httpserver.HttpServer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread

/**
 * #542: saving over a file the user already has. A failed save never deletes or changes it, an empty
 * file the picker has just created does not stay behind, and no temporary file is left.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class MediaSaveSafetyTest {

    /** One picked document, backed by a real file. */
    class PickedDocument : ContentProvider() {
        override fun onCreate() = true

        override fun query(uri: Uri, projection: Array<String>?, sel: String?, args: Array<String>?, sort: String?): Cursor {
            val columns = projection ?: arrayOf(DocumentsContract.Document.COLUMN_LAST_MODIFIED)
            return MatrixCursor(columns).apply {
                addRow(
                    columns.map { column ->
                        when (column) {
                            DocumentsContract.Document.COLUMN_LAST_MODIFIED -> if (tellsTime) file.lastModified() else null
                            DocumentsContract.Document.COLUMN_SIZE -> file.length()
                            else -> "picked.png"
                        }
                    },
                )
            }
        }

        override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
            openedModes += mode
            if (mode == "wt" && refusesTruncate) throw IllegalArgumentException("Unsupported mode: wt")
            pipe?.takeIf { mode != "r" }?.let { return ParcelFileDescriptor.open(it, ParcelFileDescriptor.MODE_WRITE_ONLY) }
            val flags = when (mode) {
                "r" -> ParcelFileDescriptor.MODE_READ_ONLY
                "wt" -> ParcelFileDescriptor.MODE_WRITE_ONLY or ParcelFileDescriptor.MODE_TRUNCATE
                // As on Android 10 and later: plain "w" keeps the old bytes.
                else -> ParcelFileDescriptor.MODE_WRITE_ONLY
            }
            return ParcelFileDescriptor.open(file, flags)
        }

        override fun call(method: String, arg: String?, extras: Bundle?): Bundle {
            if (method == "android:deleteDocument") {
                deletions++
                file.delete()
            }
            return Bundle()
        }

        override fun getType(uri: Uri) = "image/png"
        override fun insert(uri: Uri, values: ContentValues?): Uri? = null
        override fun delete(uri: Uri, sel: String?, args: Array<String>?) = 0
        override fun update(uri: Uri, values: ContentValues?, sel: String?, args: Array<String>?) = 0

        companion object {
            lateinit var file: File
            var refusesTruncate = false
            /** Set for a provider that takes data through a pipe, as cloud storage apps do. */
            var pipe: File? = null
            var tellsTime = true
            var deletions = 0
            val openedModes = mutableListOf<String>()
        }
    }

    private val hexId = "0123456789abcdef0123456789abcdef"
    private val target = Uri.parse("content://docs.test/picked")
    private val received = ByteArray(200_000) { (it * 31).toByte() }
    private val old = ByteArray(350_000) { 7 }

    private lateinit var activity: Activity
    private lateinit var webView: WebView
    private lateinit var server: HttpServer
    private lateinit var origin: String
    private val executor = Executors.newSingleThreadExecutor()
    private val feedback = mutableListOf<Pair<String?, String>>()

    @Volatile
    private var status = 200

    @Before
    fun setUp() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/media/$hexId") { ex ->
            ex.sendResponseHeaders(status, received.size.toLong())
            ex.responseBody.use { it.write(received) }
        }
        server.start()
        activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        webView = WebView(activity)
        serveFrom("http://127.0.0.1:${server.address.port}")
        PickedDocument.file = File.createTempFile("picked", ".png")
        PickedDocument.refusesTruncate = false
        PickedDocument.pipe = null
        PickedDocument.tellsTime = true
        PickedDocument.deletions = 0
        PickedDocument.openedModes.clear()
        Robolectric.setupContentProvider(PickedDocument::class.java, "docs.test")
    }

    @After
    fun tearDown() {
        server.stop(0)
        executor.shutdownNow()
        PickedDocument.file.delete()
    }

    private fun serveFrom(url: String) {
        origin = url
        webView.loadUrl("$url/")
    }

    private fun bridge() = AndroidMediaBridge(
        context = activity,
        webViewProvider = { webView },
        configuredServerUrlProvider = { origin },
        onLaunchCreateDocument = { true },
        onLaunchShareChooser = { true },
        onDownloadListenerFeedback = { name, code -> feedback += name to code },
        cookieProvider = { null },
        ioExecutor = executor,
    )

    /** The user picks a file that was there before. */
    private fun pickExisting(content: ByteArray = old) {
        PickedDocument.file.writeBytes(content)
        PickedDocument.file.setLastModified(System.currentTimeMillis() - 60_000)
    }

    /** The user types a new name: the picker creates an empty file while it is open. */
    private fun pickNew() {
        PickedDocument.file.writeBytes(ByteArray(0))
        PickedDocument.file.setLastModified(System.currentTimeMillis() + 2_000)
    }

    private fun save(media: AndroidMediaBridge = bridge(), pick: () -> Unit): String? {
        media.saveMedia("req1", "/api/media/$hexId", "a.png", "image/png")
        pick()
        media.onCreateDocumentResult(Activity.RESULT_OK, target)
        settle()
        return shadowOf(webView).lastEvaluatedJavascript?.substringAfter("\"req1\",")?.removeSuffix(")")
    }

    /** Runs everything the bridge has queued so far. */
    private fun settle() {
        if (!executor.isShutdown) executor.submit {}.get(20, TimeUnit.SECONDS)
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun assertOldFileUntouched(what: String) {
        assertTrue("$what: the user's file is still there", PickedDocument.file.exists())
        assertArrayEquals("$what: and unchanged", old, PickedDocument.file.readBytes())
        assertEquals("$what: nothing was deleted", 0, PickedDocument.deletions)
        assertFalse("$what: it was not even opened for writing", PickedDocument.openedModes.any { it.startsWith("w") })
        assertNoTempFiles(what)
    }

    private fun assertNoTempFiles(what: String) {
        val left = activity.cacheDir.walk().filter { it.isFile }.map { it.name }.toList()
        assertEquals("$what: no temporary file", emptyList<String>(), left)
    }

    /** A server that promises more than it sends, then hangs up (or waits for `release`). */
    private fun brokenServer(release: CountDownLatch? = null, sent: CountDownLatch? = null): ServerSocket {
        val socket = ServerSocket(0)
        thread(isDaemon = true) {
            runCatching {
                socket.accept().use { client ->
                    client.getInputStream().read(ByteArray(4096))
                    client.getOutputStream().apply {
                        write("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: ${received.size}\r\n\r\n".toByteArray())
                        write(received, 0, 60_000)
                        flush()
                    }
                    sent?.countDown()
                    release?.await(15, TimeUnit.SECONDS)
                }
            }
        }
        return socket
    }

    @Test
    fun noConnectionLeavesTheExistingFileAlone() {
        server.stop(0)
        assertEquals("\"error\",\"io-error\"", save { pickExisting() })
        assertOldFileUntouched("no connection")
    }

    @Test
    fun httpErrorsLeaveTheExistingFileAlone() {
        for (code in listOf(401, 404, 500, 503)) {
            status = code
            assertEquals("\"error\",\"http-$code\"", save { pickExisting() })
            assertOldFileUntouched("HTTP $code")
        }
    }

    @Test
    fun aConnectionCutHalfwayLeavesTheExistingFileAlone() {
        brokenServer().use { socket ->
            serveFrom("http://127.0.0.1:${socket.localPort}")
            assertEquals("\"error\",\"io-error\"", save { pickExisting() })
            assertOldFileUntouched("cut halfway")
        }
    }

    @Test
    fun closingTheScreenWhileReceivingLeavesTheExistingFileAlone() {
        val release = CountDownLatch(1)
        val sent = CountDownLatch(1)
        brokenServer(release, sent).use { socket ->
            serveFrom("http://127.0.0.1:${socket.localPort}")
            val media = bridge()
            media.saveMedia("req1", "/api/media/$hexId", "a.png", "image/png")
            pickExisting()
            media.onCreateDocumentResult(Activity.RESULT_OK, target)
            assertTrue(sent.await(10, TimeUnit.SECONDS))
            media.shutdown()
            release.countDown()
            assertTrue(executor.awaitTermination(20, TimeUnit.SECONDS))
            assertOldFileUntouched("screen closed")
        }
    }

    @Test
    fun cancellingThePickerTouchesNothing() {
        val media = bridge()
        media.saveMedia("req1", "/api/media/$hexId", "a.png", "image/png")
        pickExisting()
        media.onCreateDocumentResult(Activity.RESULT_CANCELED, null)
        settle()
        assertOldFileUntouched("picker cancelled")
    }

    @Test
    fun aWriteThatFailsHalfwayNeverDeletesTheExistingFile() {
        failWritesAfter(50_000)
        assertEquals("\"error\",\"destination-error\"", save { pickExisting() })
        assertTrue(PickedDocument.file.exists())
        assertEquals(0, PickedDocument.deletions)
        assertNoTempFiles("write failed")

        // The same failure on a file this save created: half a picture does not stay behind.
        save { pickNew() }
        assertEquals(1, PickedDocument.deletions)
        assertNoTempFiles("write to a new file failed")
    }

    private fun failWritesAfter(limit: Int, message: String = "disk error") {
        shadowOf(activity.contentResolver).registerOutputStreamSupplier(target) {
            object : OutputStream() {
                var total = 0
                override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)
                override fun write(b: ByteArray, off: Int, len: Int) {
                    total += len
                    if (total > limit) throw IOException(message)
                }
            }
        }
    }

    @Test
    fun aNewEmptyFileDoesNotStayAfterAFailure() {
        status = 500
        save { pickNew() }
        assertFalse("the file the picker created is gone", PickedDocument.file.exists())
        assertNoTempFiles("new file")
    }

    @Test
    fun aFileThatMayHaveBeenThereBeforeIsKeptEvenIfEmpty() {
        status = 500
        save { pickExisting(ByteArray(0)) }
        assertTrue("an old empty file", PickedDocument.file.exists())

        PickedDocument.tellsTime = false
        save { pickNew() }
        assertTrue("no way to tell", PickedDocument.file.exists())
        assertEquals(0, PickedDocument.deletions)
    }

    @Test
    fun savingOverALongerFileLeavesExactlyTheReceivedBytes() {
        for (refuses in listOf(false, true)) {
            PickedDocument.refusesTruncate = refuses
            PickedDocument.openedModes.clear()
            assertEquals("\"saved\",\"picked.png\"", save { pickExisting() })
            assertArrayEquals("refuses wt: $refuses", received, PickedDocument.file.readBytes())
            assertEquals(if (refuses) listOf("wt", "w") else listOf("wt"), PickedDocument.openedModes.filter { it != "r" })
            assertNoTempFiles("saved")
        }
    }

    @Test
    fun aDestinationThatCannotBeEmptiedNeverReportsASave() {
        PickedDocument.refusesTruncate = true
        // A real pipe: Robolectric's createPipe() is an ordinary file underneath.
        val pipe = File(activity.filesDir, "pipe")
        assertEquals(0, ProcessBuilder("mkfifo", pipe.path).start().waitFor())
        PickedDocument.pipe = pipe
        val arrived = AtomicLong()
        thread(isDaemon = true) {
            pipe.inputStream().use { input ->
                val buffer = ByteArray(8192)
                while (true) arrived.addAndGet(input.read(buffer).takeIf { it > 0 }?.toLong() ?: break)
            }
        }
        assertEquals("\"error\",\"destination-error\"", save { pickExisting() })
        assertEquals("nothing was written over the old data", 0L, arrived.get())
        assertEquals(0, PickedDocument.deletions)
        assertNoTempFiles("cannot be emptied")
    }

    @Test
    fun aFullDeviceIsNamedAsTheReason() {
        failWritesAfter(50_000, "write failed: ENOSPC (No space left on device)")
        assertEquals("\"error\",\"no-space\"", save { pickExisting() })
        assertEquals("空き容量が足りません", activity.getString(AndroidMediaBridge.failureReasonRes("no-space")))
    }

    @Test
    fun aFileThatWillNotFitIsNotEmptiedFirst() {
        val media = AndroidMediaBridge(
            context = activity,
            webViewProvider = { webView },
            configuredServerUrlProvider = { origin },
            onLaunchCreateDocument = { true },
            onLaunchShareChooser = { true },
            cookieProvider = { null },
            ioExecutor = executor,
            roomFor = { received.size - 1L },
        )
        assertEquals("\"error\",\"no-space\"", save(media) { pickExisting() })
        assertOldFileUntouched("no room")
    }

    @Test
    fun leftoverTempFilesAreSweptAtStart() {
        val dir = File(activity.cacheDir, AndroidMediaBridge.SAVE_TEMP_SUBDIR).apply { mkdirs() }
        File(dir, "save-from-a-killed-process").writeBytes(old)
        bridge()
        settle()
        assertNoTempFiles("start")
    }

    @Test
    fun aNewFilePickedForAPageThatIsGoneIsRemovedAndReported() {
        // The system restarted the screen under the picker: a new bridge gets the result.
        val media = bridge()
        media.pickerOpenedAt = System.currentTimeMillis()
        pickNew()
        media.onCreateDocumentResult(Activity.RESULT_OK, target)
        settle()
        assertFalse(PickedDocument.file.exists())
        assertEquals(listOf<Pair<String?, String>>(null to "picker-interrupted"), feedback)
        assertNull(media.pickerOpenedAt)
    }

    @Test
    fun aPageThatMovedAwayLeavesNoNewFileAndKeepsAnOldOne() {
        for ((pick, deletions) in listOf(::pickNew to 1, { pickExisting() } to 0)) {
            PickedDocument.deletions = 0
            serveFrom(origin)
            val moved = bridge()
            moved.saveMedia("req1", "/api/media/$hexId", "a.png", "image/png")
            pick()
            webView.loadUrl("https://evil.example/")
            moved.onCreateDocumentResult(Activity.RESULT_OK, target)
            settle()
            assertEquals("only the new file goes", deletions, PickedDocument.deletions)
        }
        assertOldFileUntouched("page moved away")
    }
}
