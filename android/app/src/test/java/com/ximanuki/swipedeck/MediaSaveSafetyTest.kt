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
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/**
 * #542: saving over a file the user already has. A failed save never deletes or changes it, whatever
 * failed and however late, an empty file the picker has just created does not stay behind, and no
 * temporary file is left.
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
                            DocumentsContract.Document.COLUMN_LAST_MODIFIED -> when {
                                !tellsTime -> null
                                alwaysNow -> System.currentTimeMillis()
                                else -> file.lastModified()
                            }
                            DocumentsContract.Document.COLUMN_SIZE -> file.length()
                            else -> "picked.png"
                        }
                    },
                )
            }
        }

        override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
            openedModes += mode
            if (mode == "r" && refusesRead) throw FileNotFoundException("Write only")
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
            var alwaysNow = false
            var refusesRead = false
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

    private var chooserOpened = 0

    @Volatile
    private var status = 200

    @Before
    fun setUp() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/media/$hexId") { ex ->
            ex.sendResponseHeaders(status, if (status == 204) -1 else received.size.toLong())
            ex.responseBody.use { if (status != 204) it.write(received) }
        }
        server.start()
        activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        webView = WebView(activity)
        serveFrom("http://127.0.0.1:${server.address.port}")
        PickedDocument.file = File.createTempFile("picked", ".png")
        PickedDocument.refusesTruncate = false
        PickedDocument.pipe = null
        PickedDocument.tellsTime = true
        PickedDocument.alwaysNow = false
        PickedDocument.refusesRead = false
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

    private fun bridge(executor: ExecutorService = this.executor) = AndroidMediaBridge(
        context = activity,
        webViewProvider = { webView },
        configuredServerUrlProvider = { origin },
        onLaunchCreateDocument = { true },
        onLaunchShareChooser = { chooserOpened++; true },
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

    /** The document was written to, and holds what it held before. */
    private fun assertOldContentIsBack(what: String) {
        assertTrue("$what: the user's file is still there", PickedDocument.file.exists())
        assertArrayEquals("$what: with its old content", old, PickedDocument.file.readBytes())
        assertEquals("$what: nothing was deleted", 0, PickedDocument.deletions)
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

    /** 206 is a part of the file, whatever its own length says, and 204 has nothing in it. */
    @Test
    fun onlyA200IsTheWholeFile() {
        for (code in listOf(206, 204, 203)) {
            status = code
            assertEquals("\"error\",\"http-$code\"", save { pickExisting() })
            assertOldFileUntouched("HTTP $code")

            var opened = 0
            val result = AndroidMediaBridge.fetchMediaToStream(
                rawUrl = "$origin/api/media/$hexId",
                configuredServerUrl = origin,
                outputStreamProvider = { opened++; ByteArrayOutputStream() },
                cookieProvider = { null },
            )
            assertEquals(FetchMediaResult.Error("http-$code"), result)
            assertEquals("HTTP $code opens no destination", 0, opened)

            bridge().shareMedia("req2", "/api/media/$hexId", "a.png", "image/png")
            settle()
            assertEquals("no share sheet for HTTP $code", 0, chooserOpened)
            assertTrue(shadowOf(webView).lastEvaluatedJavascript.contains("\"req2\",\"error\",\"http-$code\""))
            assertNoTempFiles("shared, HTTP $code")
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

    /** What goes wrong with one opening of the document for writing. */
    private class Trouble(
        val failAfter: Int = Int.MAX_VALUE,
        val failOnClose: Boolean = false,
        /** Takes the data and keeps none of it, without an error. */
        val loses: Boolean = false,
        val message: String = "disk error",
        val onFailure: () -> Unit = {},
    )

    /** How often the document was opened for writing since [troubles] was last called. */
    private val openings = AtomicInteger()

    /**
     * The document as `"wt"` gives it, emptied and then filled, but the first openings run into trouble.
     * The data written until then really is in the file.
     */
    private fun troubles(vararg troubles: Trouble) {
        openings.set(0)
        shadowOf(activity.contentResolver).registerOutputStreamSupplier(target) {
            val trouble = troubles.getOrNull(openings.getAndIncrement()) ?: Trouble()
            object : OutputStream() {
                val file = FileOutputStream(PickedDocument.file)
                var total = 0
                var closed = false
                override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)
                override fun write(b: ByteArray, off: Int, len: Int) {
                    val fits = minOf(len, trouble.failAfter - total)
                    if (!trouble.loses) file.write(b, off, fits)
                    total += fits
                    if (fits < len) {
                        trouble.onFailure()
                        throw IOException(trouble.message)
                    }
                }

                override fun close() {
                    if (closed) return
                    closed = true
                    file.close()
                    if (trouble.failOnClose) throw IOException(trouble.message)
                }
            }
        }
    }

    @Test
    fun aWriteThatFailsHalfwayPutsTheOldContentBack() {
        troubles(Trouble(failAfter = 50_000))
        assertEquals("\"error\",\"destination-error\"", save { pickExisting() })
        assertOldContentIsBack("write failed")

        // The same failure on a file this save created: half a picture does not stay behind.
        troubles(Trouble(failAfter = 50_000))
        save { pickNew() }
        assertEquals(1, PickedDocument.deletions)
        assertNoTempFiles("write to a new file failed")
    }

    @Test
    fun aFailureOnClosePutsTheOldContentBack() {
        troubles(Trouble(failOnClose = true))
        assertEquals("\"error\",\"destination-error\"", save { pickExisting() })
        assertOldContentIsBack("close failed")
    }

    @Test
    fun anExistingEmptyFileIsEmptyAgainAfterAFailedWrite() {
        troubles(Trouble(failAfter = 50_000))
        assertEquals("\"error\",\"destination-error\"", save { pickExisting(ByteArray(0)) })
        assertTrue(PickedDocument.file.exists())
        assertEquals(0L, PickedDocument.file.length())
        assertNoTempFiles("old empty file")
    }

    @Test
    fun aFailedRestoreIsTriedOnceMore() {
        for (second in listOf(Trouble(failAfter = 10_000), Trouble(failOnClose = true, loses = true), Trouble(loses = true))) {
            troubles(Trouble(failAfter = 50_000), second)
            assertEquals("\"error\",\"destination-error\"", save { pickExisting() })
            assertOldContentIsBack("restored at the second try")
            assertEquals(3, openings.get())
        }
    }

    @Test
    fun aRestoreThatFailsTwiceIsReportedAsSuch() {
        val broken = Trouble(failAfter = 50_000)
        troubles(broken, broken, broken, broken)
        assertEquals("\"error\",\"restore-failed\"", save { pickExisting() })
        assertEquals("one save and two tries to undo it", 3, openings.get())
        assertEquals(0, PickedDocument.deletions)
        assertNoTempFiles("restore failed")
        assertEquals("元のファイルも戻せませんでした", activity.getString(AndroidMediaBridge.failureReasonRes("restore-failed")))
    }

    @Test
    fun aDocumentThatCannotBeSetAsideIsNeverOpenedForWriting() {
        PickedDocument.refusesRead = true
        assertEquals("\"error\",\"destination-error\"", save { pickExisting() })
        assertOldFileUntouched("cannot be read")
        PickedDocument.refusesRead = false

        for ((message, code) in listOf("lost" to "destination-error", "write failed: ENOSPC" to "no-space")) {
            shadowOf(activity.contentResolver).registerInputStreamSupplier(target) {
                object : InputStream() {
                    val source = old.inputStream()
                    override fun read(): Int = if (source.available() > 100_000) source.read() else throw IOException(message)
                }
            }
            assertEquals("\"error\",\"$code\"", save { pickExisting() })
            assertOldFileUntouched("reading fails halfway: $message")
        }
    }

    @Test
    fun aRunningWriteAndItsUndoingOutliveTheScreen() {
        val writing = CountDownLatch(1)
        val release = CountDownLatch(1)
        troubles(Trouble(failAfter = 50_000, onFailure = { writing.countDown(); release.await(15, TimeUnit.SECONDS) }))
        val media = bridge()
        media.saveMedia("req1", "/api/media/$hexId", "a.png", "image/png")
        pickExisting()
        media.onCreateDocumentResult(Activity.RESULT_OK, target)
        assertTrue(writing.await(10, TimeUnit.SECONDS))

        // The screen is closed and opened again: the new one sweeps up what killed saves left behind.
        media.shutdown()
        val next = Executors.newSingleThreadExecutor()
        bridge(next)
        next.submit {}.get(10, TimeUnit.SECONDS)
        next.shutdown()

        release.countDown()
        assertTrue(executor.awaitTermination(20, TimeUnit.SECONDS))
        assertOldContentIsBack("screen restarted")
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
    fun aProviderThatAlwaysAnswersNowIsNotTakenForANewFile() {
        status = 500
        PickedDocument.alwaysNow = true
        save { pickExisting(ByteArray(0)) }
        assertTrue("the user's empty file", PickedDocument.file.exists())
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
    fun aDestinationThatCannotBeEmptiedNeverReportsASaveAndKeepsItsContent() {
        PickedDocument.refusesTruncate = true
        // A real pipe: Robolectric's createPipe() is an ordinary file underneath.
        val pipe = File(activity.filesDir, "pipe")
        assertEquals(0, ProcessBuilder("mkfifo", pipe.path).start().waitFor())
        PickedDocument.pipe = pipe
        // Stores what came through the pipe as the whole new document, a moment after it was closed.
        val stored = CopyOnWriteArrayList<ByteArray>()
        thread(isDaemon = true) {
            while (true) {
                val data = runCatching { pipe.readBytes() }.getOrNull() ?: break
                Thread.sleep(100)
                stored += data
                PickedDocument.file.writeBytes(data)
            }
        }
        assertEquals("\"error\",\"destination-error\"", save { pickExisting() })
        // The provider stores the last thing it was sent a little later.
        var settled = -1
        while (settled != stored.size || settled == 0) {
            settled = stored.size
            Thread.sleep(300)
        }
        assertOldContentIsBack("cannot be emptied")
        assertTrue("none of the new data was stored", stored.all { it.isEmpty() || it.contentEquals(old) })
    }

    @Test
    fun aFullDeviceIsNamedAsTheReason() {
        troubles(Trouble(failAfter = 50_000, message = "write failed: ENOSPC (No space left on device)"))
        assertEquals("\"error\",\"no-space\"", save { pickExisting() })
        assertOldContentIsBack("device full")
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

    /** Answers one request with exactly these bytes, then hangs up. */
    private fun answering(head: String, vararg body: ByteArray, block: () -> Unit) {
        ServerSocket(0).use { socket ->
            thread(isDaemon = true) {
                runCatching {
                    socket.accept().use { client ->
                        val request = client.getInputStream().bufferedReader(Charsets.ISO_8859_1)
                        lastRequest = generateSequence { request.readLine()?.takeIf { it.isNotEmpty() } }.toList()
                        client.getOutputStream().apply {
                            write("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\n$head\r\n".toByteArray())
                            body.forEach { write(it) }
                            flush()
                        }
                    }
                }
            }
            serveFrom("http://127.0.0.1:${socket.localPort}")
            block()
        }
    }

    @Volatile
    private var lastRequest = emptyList<String>()

    private fun chunk(data: ByteArray) = "${data.size.toString(16)}\r\n".toByteArray() + data + "\r\n".toByteArray()
    private val lastChunk = "0\r\n\r\n".toByteArray()

    @Test
    fun anAnswerThatMayBeCutShortNeverReachesTheDocument() {
        val part = received.copyOf(60_000)
        val size = "X-SwipeDeck-Length: ${received.size}\r\n"
        val chunked = "Transfer-Encoding: chunked\r\n"
        val cases = listOf<Triple<String, String, List<ByteArray>>>(
            Triple("no length, the connection just closes", "Connection: close\r\n", listOf(part)),
            Triple("chunked, cut inside a chunk", chunked, listOf(chunk(part), "ffff\r\n".toByteArray(), part.copyOf(100))),
            Triple("chunked, the last chunk is missing", chunked, listOf(chunk(part))),
            Triple("a relay ended a short body properly", size + chunked, listOf(chunk(part), lastChunk)),
            Triple("a relay set the length of a short body", size + "Content-Length: ${part.size}\r\n", listOf(part)),
            Triple("longer than the file", "X-SwipeDeck-Length: 10\r\n" + chunked, listOf(chunk(part), lastChunk)),
            Triple("compressed all the same", "Content-Encoding: gzip\r\nContent-Length: ${part.size}\r\n", listOf(part)),
        )
        for ((what, head, body) in cases) {
            answering(head, *body.toTypedArray()) {
                assertEquals(what, "\"error\",\"io-error\"", save { pickExisting() })
                assertOldFileUntouched(what)
            }
        }
    }

    @Test
    fun aCompleteAnswerIsSavedHoweverItsLengthIsTold() {
        val size = "X-SwipeDeck-Length: ${received.size}\r\n"
        val chunked = "Transfer-Encoding: chunked\r\n"
        val chunks = listOf(chunk(received.copyOf(70_000)), chunk(received.copyOfRange(70_000, received.size)), lastChunk)
        val cases = listOf<Triple<String, String, List<ByteArray>>>(
            Triple("a server before v0.6.1", "Content-Length: ${received.size}\r\n", listOf(received)),
            Triple("this server", size + "Content-Length: ${received.size}\r\n", listOf(received)),
            Triple("a relay made it chunked", size + chunked, chunks),
            Triple("a relay made an older server's answer chunked", chunked, chunks),
            Triple("no Content-Length, but the file's size", size + "Connection: close\r\n", listOf(received)),
        )
        for ((what, head, body) in cases) {
            answering(head, *body.toTypedArray()) {
                assertEquals(what, "\"saved\",\"picked.png\"", save { pickExisting() })
                assertArrayEquals(what, received, PickedDocument.file.readBytes())
                assertNoTempFiles(what)
                assertTrue(what, lastRequest.any { it.equals("Accept-Encoding: identity", ignoreCase = true) })
            }
        }
    }

    @Test
    fun aSecondSaveWhileThePickerIsOpenIsAnsweredAndTheFirstOneIsSaved() {
        val answers = mutableListOf<String>()
        fun answered() = shadowOf(webView).lastEvaluatedJavascript?.substringAfter("Callback?.(").also { answers += it.toString() }
        val media = bridge()
        media.saveMedia("req1", "/api/media/$hexId", "a.png", "image/png")
        media.saveMedia("req2", "/api/media/$hexId", "b.png", "image/png")
        assertEquals("\"req2\",\"error\",\"picker-busy\")", answered())
        media.handleDownloadListener("/api/media/$hexId", null, "image/png")
        assertEquals(listOf<Pair<String?, String>>(null to "picker-busy"), feedback)

        pickExisting()
        media.onCreateDocumentResult(Activity.RESULT_OK, target)
        settle()
        assertEquals("\"req1\",\"saved\",\"picked.png\")", answered())
        assertArrayEquals(received, PickedDocument.file.readBytes())

        // The other way round: a tapped link has the picker, a button asks meanwhile.
        media.handleDownloadListener("/api/media/$hexId", null, "image/png")
        media.saveMedia("req3", "/api/media/$hexId", "c.png", "image/png")
        assertEquals("\"req3\",\"error\",\"picker-busy\")", answered())
        media.onCreateDocumentResult(Activity.RESULT_OK, target)
        settle()
        assertEquals("picked.png" to "", feedback.last())

        // Nothing is left over that would refuse the next one.
        assertEquals("\"saved\",\"picked.png\"", save(media) { pickExisting() })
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
