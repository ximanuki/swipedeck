package com.ximanuki.swipedeck

import android.content.Intent
import android.net.Uri
import com.sun.net.httpserver.HttpServer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicReference

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AndroidMediaBridgeTest {

    private val configured = "https://deck.example.ts.net:7443"
    private val hexId = "0123456789abcdef0123456789abcdef"

    @Test
    fun validatesOnlyAllowedSameOriginMediaPathsAndRejectsTraversalAndForeignOrigins() {
        // Allowed canonical media prefixes (both relative and full same-origin URLs)
        val allowed = listOf(
            "/api/media/$hexId",
            "/api/media/$hexId?download=1",
            "/api/history-media/$hexId?download=1",
            "/api/agent/attachment/$hexId",
            "/api/comment/attachment/$hexId?download=1",
            "/api/inbox/attachments/$hexId?download=1",
            "/api/sandbox-media/demo-screen-specimen",
            "$configured/api/media/$hexId?download=1",
            "$configured/api/history-media/$hexId",
            "$configured/api/agent/attachment/$hexId?download=1#frag",
            "$configured/api/comment/attachment/$hexId",
        )
        for (url in allowed) {
            val validated = AndroidMediaBridge.validateMediaUrl(url, configured)
            assertNotNull("Expected allowed URL: $url", validated)
            assertTrue("Must start with configured origin: $validated", validated!!.startsWith(configured))
            assertFalse("Fragment must be stripped: $validated", '#' in validated)
        }

        // Rejected: disallowed paths, traversal, encoded traversal, bad schemes, cross-origin
        val rejected = listOf(
            null,
            "",
            "   ",
            "/api/queue",
            "/api/inbox/asks/$hexId",
            "/api/inbox/attachments/",
            "/api/inbox/attachments/../asks",
            "/api/sandbox-media/../queue",
            "/api/sandbox-media/a/b",
            "/api/media/",
            "/api/media/$hexId/extra",
            "/api/media/../queue",
            "/api/media/%2e%2e/queue",
            "/api/media/%2E%2E/queue",
            "/api/media/%252e%252e/queue",
            "/api/media/abc%2fdef",
            "/api/media/abc%5cdef",
            "/api/media/abc\\def",
            "/api/media/abc%00def",
            "//evil.example/api/media/$hexId",
            "https://evil.example/api/media/$hexId",
            "http://deck.example.ts.net:7443/api/media/$hexId",
            "https://deck.example.ts.net:8443/api/media/$hexId",
            "https://user@deck.example.ts.net:7443/api/media/$hexId",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "content://com.ximanuki.swipedeck.fileprovider/shared_media/a.png",
            "data:image/png;base64,iVBORw0KGgo=",
            "blob:https://deck.example.ts.net:7443/uuid",
            "$configured/api/media/$hexId\r\nX-Inject: 1",
            // L3 R1 P1-1 regression: authority immediately followed by '?' or '#' smuggling allowed path in query/fragment
            "$configured?x=/api/media/$hexId",
            "$configured?/api/media/$hexId",
            "$configured?a=1&b=/api/agent/attachment/$hexId",
            "$configured#?/api/media/$hexId",
            "$configured/api/media/$hexId?bad={unencoded}",
            "$configured/api/media/$hexId?bad=\"quote\"",
        )
        for (url in rejected) {
            assertNull("Expected rejection for: $url", AndroidMediaBridge.validateMediaUrl(url, configured))
        }
    }

    @Test
    fun validatesRequestIdStrictly() {
        assertTrue(AndroidMediaBridge.isValidRequestId("media_1_ab12cd34"))
        assertTrue(AndroidMediaBridge.isValidRequestId("req-01_AZ"))
        assertFalse(AndroidMediaBridge.isValidRequestId(null))
        assertFalse(AndroidMediaBridge.isValidRequestId(""))
        assertFalse(AndroidMediaBridge.isValidRequestId("bad id"))
        assertFalse(AndroidMediaBridge.isValidRequestId("';alert(1);//"))
        assertFalse(AndroidMediaBridge.isValidRequestId("a".repeat(65)))
    }

    @Test
    fun sanitizesFileNamesAndParsesRfc5987ContentDisposition() {
        assertEquals("設計図.png", AndroidMediaBridge.sanitizeFileName("/Users/alice/secret/設計図.png", "image/png"))
        assertEquals("report.pdf", AndroidMediaBridge.sanitizeFileName("C:\\Users\\bob\\report.pdf", "application/pdf"))
        assertEquals("スクリーンショット.png", AndroidMediaBridge.sanitizeFileName("スクリーンショット", "image/png"))
        assertEquals("hidden.webp", AndroidMediaBridge.sanitizeFileName("..hidden", "image/webp"))
        assertEquals("attachment.jpg", AndroidMediaBridge.sanitizeFileName("...", "image/jpeg"))
        assertEquals("attachment.mp4", AndroidMediaBridge.sanitizeFileName("", "video/mp4"))
        assertEquals("evil X-Injected_ 1.png", AndroidMediaBridge.sanitizeFileName("evil\r\nX-Injected: 1\u0000.png", "image/png"))
        assertEquals("name gpj.exe", AndroidMediaBridge.sanitizeFileName("name\u202Egpj.exe", "image/png"))

        // RFC 5987 UTF-8 Japanese filename parsing
        val cd = "attachment; filename=\"attachment.png\"; filename*=UTF-8''%E8%A8%AD%E8%A8%88%E3%83%AC%E3%83%93%E3%83%A5%E3%83%BC.png"
        assertEquals("設計レビュー.png", AndroidMediaBridge.parseContentDispositionFilename(cd, "image/png"))

        val cdAscii = "attachment; filename=\"demo-preview.mp4\""
        assertEquals("demo-preview.mp4", AndroidMediaBridge.parseContentDispositionFilename(cdAscii, "video/mp4"))
    }

    @Test
    fun buildsSafeCreateDocumentAndShareChooserIntentsWithoutFileUris() {
        val createIntent = AndroidMediaBridge.buildCreateDocumentIntent("設計レビュー.png", "image/png")
        assertEquals(Intent.ACTION_CREATE_DOCUMENT, createIntent.action)
        assertTrue(createIntent.hasCategory(Intent.CATEGORY_OPENABLE))
        assertEquals("image/png", createIntent.type)
        assertEquals("設計レビュー.png", createIntent.getStringExtra(Intent.EXTRA_TITLE))

        val contentUri = Uri.parse("content://com.ximanuki.swipedeck.fileprovider/shared_media/req1/photo.png")
        val chooser = AndroidMediaBridge.buildShareChooserIntent(contentUri, "photo.png", "image/png")
        assertEquals(Intent.ACTION_CHOOSER, chooser.action)
        assertTrue((chooser.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0)
        @Suppress("DEPRECATION")
        val inner = chooser.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
        assertNotNull(inner)
        assertEquals(Intent.ACTION_SEND, inner!!.action)
        assertEquals("image/png", inner.type)
        assertTrue((inner.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0)
        assertNotNull(inner.clipData)
        assertEquals(contentUri, inner.clipData!!.getItemAt(0).uri)

        // Reject file:// URIs strictly
        var threw = false
        try {
            AndroidMediaBridge.buildShareChooserIntent(Uri.parse("file:///tmp/photo.png"), "photo.png", "image/png")
        } catch (_: IllegalArgumentException) {
            threw = true
        }
        assertTrue("file:// URI must throw IllegalArgumentException", threw)
    }

    @Test
    fun cleansUpOldAndExcessSharedMediaTempFiles() {
        val tempRoot = java.nio.file.Files.createTempDirectory("swipedeck-shared-test-").toFile()
        try {
            val now = 1_000_000_000L
            val expired = File(tempRoot, "expired_req").apply {
                mkdirs()
                File(this, "old.png").writeBytes(byteArrayOf(1, 2, 3))
                setLastModified(now - 60L * 60_000L)
            }
            val fresh = (1..4).map { i ->
                File(tempRoot, "fresh_$i").apply {
                    mkdirs()
                    File(this, "f$i.png").writeBytes(byteArrayOf(i.toByte()))
                    setLastModified(now - (5 - i) * 1000L)
                }
            }
            AndroidMediaBridge.cleanupSharedMediaDir(
                sharedDir = tempRoot,
                nowMs = now,
                maxAgeMs = 30L * 60_000L,
                maxEntries = 2,
            )
            assertFalse("Expired entry must be removed", expired.exists())
            assertFalse("Oldest excess entry must be removed", fresh[0].exists())
            assertFalse("Second oldest excess entry must be removed", fresh[1].exists())
            assertTrue("Newest 2 entries kept", fresh[2].exists())
            assertTrue("Newest 2 entries kept", fresh[3].exists())
        } finally {
            tempRoot.deleteRecursively()
        }
    }

    @Test
    fun streamsSameOriginWithCookieBlocksCrossOriginRedirectsAndEnforcesSizeLimit() {
        val evilCookieSeen = AtomicReference<String?>(null)
        val evilServer = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        evilServer.createContext("/") { ex ->
            evilCookieSeen.set(ex.requestHeaders.getFirst("Cookie") ?: "NO_COOKIE_BUT_HIT")
            val body = "evil".toByteArray()
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        evilServer.start()

        val goodPayload = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 1, 2, 3, 4)
        val seenCookie = AtomicReference<String?>(null)
        val rootHitCookie = AtomicReference<String?>(null)
        val goodServer = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val evilPort = evilServer.address.port

        goodServer.createContext("/") { ex ->
            rootHitCookie.set(ex.requestHeaders.getFirst("Cookie") ?: "NO_COOKIE_BUT_HIT")
            val body = "<meta name=\"swipedeck-token\" content=\"secret\">".toByteArray()
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        goodServer.createContext("/api/media/$hexId") { ex ->
            seenCookie.set(ex.requestHeaders.getFirst("Cookie"))
            ex.responseHeaders.add("Content-Type", "image/png")
            ex.sendResponseHeaders(200, goodPayload.size.toLong())
            ex.responseBody.use { it.write(goodPayload) }
        }
        goodServer.createContext("/api/media/11111111111111111111111111111111") { ex ->
            // Same-origin redirect to allowed path -> should succeed
            ex.responseHeaders.add("Location", "/api/media/$hexId")
            ex.sendResponseHeaders(302, -1)
            ex.close()
        }
        goodServer.createContext("/api/media/22222222222222222222222222222222") { ex ->
            // Cross-origin redirect -> MUST be blocked without contacting evilServer or leaking Cookie
            ex.responseHeaders.add("Location", "http://127.0.0.1:$evilPort/api/media/$hexId")
            ex.sendResponseHeaders(302, -1)
            ex.close()
        }
        goodServer.createContext("/api/media/33333333333333333333333333333333") { ex ->
            // Same-origin redirect to disallowed path (/api/queue) -> MUST be blocked
            ex.responseHeaders.add("Location", "/api/queue")
            ex.sendResponseHeaders(302, -1)
            ex.close()
        }
        goodServer.createContext("/api/media/44444444444444444444444444444444") { ex ->
            // HTTP 500 error
            ex.sendResponseHeaders(500, 0)
            ex.close()
        }
        goodServer.createContext("/api/media/55555555555555555555555555555555") { ex ->
            // L3 R1 P1-1 regression: same-origin 302 to ?x=/api/media/<id> (empty path -> '/') MUST be blocked
            val selfBase = "http://127.0.0.1:${goodServer.address.port}"
            ex.responseHeaders.add("Location", "$selfBase?x=/api/media/$hexId")
            ex.sendResponseHeaders(302, -1)
            ex.close()
        }
        goodServer.start()

        try {
            val baseUrl = "http://127.0.0.1:${goodServer.address.port}"
            val cookie = "swipedeck_session=secret-token-123"

            // 1. Same-origin 200 OK forwards Cookie and copies exact bytes
            val out1 = ByteArrayOutputStream()
            val res1 = AndroidMediaBridge.fetchMediaToStream(
                rawUrl = "$baseUrl/api/media/$hexId?download=1",
                configuredServerUrl = baseUrl,
                outputStreamProvider = { out1 },
                cookieProvider = { cookie },
            )
            assertTrue("Expected Success, got $res1", res1 is FetchMediaResult.Success)
            assertEquals(cookie, seenCookie.get())
            assertArrayEquals(goodPayload, out1.toByteArray())

            // 2. Same-origin 302 to allowed media route succeeds
            val out2 = ByteArrayOutputStream()
            val res2 = AndroidMediaBridge.fetchMediaToStream(
                rawUrl = "$baseUrl/api/media/11111111111111111111111111111111",
                configuredServerUrl = baseUrl,
                outputStreamProvider = { out2 },
                cookieProvider = { cookie },
            )
            assertTrue("Expected Success on same-origin allowed redirect, got $res2", res2 is FetchMediaResult.Success)
            assertArrayEquals(goodPayload, out2.toByteArray())

            // 3. Cross-origin 302 MUST be rejected BEFORE connecting to evilServer (zero cookie leak)
            val out3 = ByteArrayOutputStream()
            val res3 = AndroidMediaBridge.fetchMediaToStream(
                rawUrl = "$baseUrl/api/media/22222222222222222222222222222222",
                configuredServerUrl = baseUrl,
                outputStreamProvider = { out3 },
                cookieProvider = { cookie },
            )
            assertEquals(FetchMediaResult.Error("redirect-blocked"), res3)
            assertNull("Evil server must NEVER be contacted on cross-origin redirect", evilCookieSeen.get())

            // 4. Same-origin 302 to disallowed path (/api/queue) MUST be rejected
            val out4 = ByteArrayOutputStream()
            val res4 = AndroidMediaBridge.fetchMediaToStream(
                rawUrl = "$baseUrl/api/media/33333333333333333333333333333333",
                configuredServerUrl = baseUrl,
                outputStreamProvider = { out4 },
                cookieProvider = { cookie },
            )
            assertEquals(FetchMediaResult.Error("redirect-blocked"), res4)

            // 5. HTTP 500 returns Error without opening output stream
            var streamOpenedOn500 = false
            val res5 = AndroidMediaBridge.fetchMediaToStream(
                rawUrl = "$baseUrl/api/media/44444444444444444444444444444444",
                configuredServerUrl = baseUrl,
                outputStreamProvider = {
                    streamOpenedOn500 = true
                    ByteArrayOutputStream()
                },
                cookieProvider = { cookie },
            )
            assertEquals(FetchMediaResult.Error("http-500"), res5)
            assertFalse("Output stream must not be opened on HTTP 500", streamOpenedOn500)

            // 6. Size cap enforcement
            val res6 = AndroidMediaBridge.fetchMediaToStream(
                rawUrl = "$baseUrl/api/media/$hexId",
                configuredServerUrl = baseUrl,
                outputStreamProvider = { ByteArrayOutputStream() },
                cookieProvider = { cookie },
                maxBytes = 4L,
            )
            assertEquals(FetchMediaResult.Error("too-large"), res6)

            // 7. L3 R1 P1-1 regression: 302 Location: $baseUrl?x=/api/media/$hexId MUST be blocked with zero '/' hit
            val out7 = ByteArrayOutputStream()
            val res7 = AndroidMediaBridge.fetchMediaToStream(
                rawUrl = "$baseUrl/api/media/55555555555555555555555555555555",
                configuredServerUrl = baseUrl,
                outputStreamProvider = { out7 },
                cookieProvider = { cookie },
            )
            assertEquals(FetchMediaResult.Error("redirect-blocked"), res7)
            assertNull("Root '/' must NEVER receive a secondary request or Cookie on ?x=/api/media/... redirect", rootHitCookie.get())
        } finally {
            goodServer.stop(0)
            evilServer.stop(0)
        }
    }
}
