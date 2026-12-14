package com.ximanuki.swipedeck

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.webkit.WebChromeClient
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

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class WebFileChooserTest {

    @Test
    fun parsesBackgroundImageSingleSelectAndPreservesStrictImageOnlyPolicy() {
        val spec = WebFileChooser.parseRequest(
            mode = WebChromeClient.FileChooserParams.MODE_OPEN,
            acceptTypes = arrayOf("image/png,image/jpeg,image/webp,image/avif"),
            isCaptureEnabled = false,
        )
        assertNotNull(spec)
        spec!!
        assertFalse(spec.allowMultiple)
        assertEquals(
            listOf("image/png", "image/jpeg", "image/webp", "image/avif"),
            spec.pickerMimeTypes,
        )
        assertFalse(WebFileChooser.MIME_OCTET_STREAM in spec.pickerMimeTypes)

        val intent = WebFileChooser.buildOpenDocumentIntent(spec)
        assertEquals(Intent.ACTION_OPEN_DOCUMENT, intent.action)
        assertTrue(intent.hasCategory(Intent.CATEGORY_OPENABLE))
        assertTrue((intent.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0)
        assertFalse(intent.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false))
        assertEquals("*/*", intent.type)
        assertArrayEquals(
            arrayOf("image/png", "image/jpeg", "image/webp", "image/avif"),
            intent.getStringArrayExtra(Intent.EXTRA_MIME_TYPES),
        )
    }

    @Test
    fun parsesBotCustomIconSingleSelect() {
        val spec = WebFileChooser.parseRequest(
            mode = WebChromeClient.FileChooserParams.MODE_OPEN,
            acceptTypes = arrayOf("image/png", "image/jpeg", "image/webp"),
            isCaptureEnabled = false,
        )
        assertNotNull(spec)
        spec!!
        assertFalse(spec.allowMultiple)
        assertEquals(listOf("image/png", "image/jpeg", "image/webp"), spec.pickerMimeTypes)
        assertTrue(
            WebFileChooser.isAllowedSelection("content", "image/webp", "bot-avatar.webp", spec),
        )
        assertFalse(
            WebFileChooser.isAllowedSelection("content", "application/pdf", "doc.pdf", spec),
        )
        assertFalse(
            WebFileChooser.isAllowedSelection("content", "image/svg+xml", "icon.svg", spec),
        )
    }

    @Test
    fun parsesAgentChatMultiSelectWithNormalizedMimesAndNoRawExtensionsInIntent() {
        val splitSpec = WebFileChooser.parseRequest(
            mode = WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE,
            acceptTypes = arrayOf("image/*", "application/pdf", "text/plain", ".md", ".json"),
            isCaptureEnabled = false,
        )
        val joinedSpec = WebFileChooser.parseRequest(
            mode = WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE,
            acceptTypes = arrayOf("image/*,application/pdf,text/plain,.md,.json"),
            isCaptureEnabled = false,
        )
        assertNotNull(splitSpec)
        assertEquals(splitSpec, joinedSpec)
        val spec = splitSpec!!

        assertTrue(spec.allowMultiple)
        assertEquals(
            listOf(
                "image/png",
                "image/jpeg",
                "image/webp",
                "application/pdf",
                "text/plain",
                "text/markdown",
                "application/json",
                "application/octet-stream",
            ),
            spec.pickerMimeTypes,
        )
        assertTrue(spec.pickerMimeTypes.none { it.startsWith(".") })
        assertFalse("image/svg+xml" in spec.pickerMimeTypes)
        assertFalse("image/svg+xml" in spec.allowedMimeTypes)

        val intent = WebFileChooser.buildOpenDocumentIntent(spec)
        assertEquals(Intent.ACTION_OPEN_DOCUMENT, intent.action)
        assertTrue(intent.hasCategory(Intent.CATEGORY_OPENABLE))
        assertTrue((intent.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0)
        assertTrue(intent.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false))
        assertEquals("*/*", intent.type)
        assertArrayEquals(
            spec.pickerMimeTypes.toTypedArray(),
            intent.getStringArrayExtra(Intent.EXTRA_MIME_TYPES),
        )
    }

    @Test
    fun rejectsDangerousUnsupportedModesCaptureAndWildcards() {
        // Capture enabled
        assertNull(
            WebFileChooser.parseRequest(
                WebChromeClient.FileChooserParams.MODE_OPEN,
                arrayOf("image/png"),
                isCaptureEnabled = true,
            ),
        )
        // Unsupported mode (MODE_SAVE = 3)
        assertNull(
            WebFileChooser.parseRequest(
                WebChromeClient.FileChooserParams.MODE_SAVE,
                arrayOf("image/png"),
                isCaptureEnabled = false,
            ),
        )
        // Empty / blank / null acceptTypes
        assertNull(WebFileChooser.parseRequest(WebChromeClient.FileChooserParams.MODE_OPEN, null, false))
        assertNull(WebFileChooser.parseRequest(WebChromeClient.FileChooserParams.MODE_OPEN, emptyArray(), false))
        assertNull(WebFileChooser.parseRequest(WebChromeClient.FileChooserParams.MODE_OPEN, arrayOf("", "  "), false))

        // Dangerous or overly broad types (alone or mixed with safe types)
        val dangerous = listOf(
            arrayOf("image/svg+xml"),
            arrayOf(".svg"),
            arrayOf("text/html"),
            arrayOf(".html"),
            arrayOf("application/javascript"),
            arrayOf(".js"),
            arrayOf("application/vnd.android.package-archive"),
            arrayOf(".apk"),
            arrayOf(".exe"),
            arrayOf(".sh"),
            arrayOf("*/*"),
            arrayOf("text/*"),
            arrayOf("application/*"),
            arrayOf("image/png", "image/svg+xml"),
            arrayOf("application/pdf", ".html"),
        )
        for (types in dangerous) {
            assertNull("Expected rejection for ${types.joinToString(",")}",
                WebFileChooser.parseRequest(WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE, types, false))
        }
    }

    @Test
    fun validatesReturnedUrisIncludingOctetStreamFallbackAndBlocksDangerousSelections() {
        val chatSpec = WebFileChooser.parseRequest(
            mode = WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE,
            acceptTypes = arrayOf("image/*,application/pdf,text/plain,.md,.json"),
            isCaptureEnabled = false,
        )!!

        // Allowed normal MIME types (including charset parameter & image/jpg alias)
        assertTrue(WebFileChooser.isAllowedSelection("content", "image/png", "shot.png", chatSpec))
        assertTrue(WebFileChooser.isAllowedSelection("content", "image/jpg", "photo.JPG", chatSpec))
        assertTrue(WebFileChooser.isAllowedSelection("content", "image/webp", null, chatSpec))
        assertTrue(WebFileChooser.isAllowedSelection("content", "application/pdf", "report.pdf", chatSpec))
        assertTrue(WebFileChooser.isAllowedSelection("content", "text/plain; charset=utf-8", "note.txt", chatSpec))
        assertTrue(WebFileChooser.isAllowedSelection("content", "text/markdown", "spec.md", chatSpec))
        assertTrue(WebFileChooser.isAllowedSelection("content", "text/x-markdown", "spec.md", chatSpec))
        assertTrue(WebFileChooser.isAllowedSelection("content", "application/json", "payload.json", chatSpec))

        // Android 14 DocumentsUI often reports .md/.json as application/octet-stream or null
        assertTrue(WebFileChooser.isAllowedSelection("content", "application/octet-stream", "README.md", chatSpec))
        assertTrue(WebFileChooser.isAllowedSelection("content", "application/octet-stream", "config.json", chatSpec))
        assertTrue(WebFileChooser.isAllowedSelection("content", null, "notes.txt", chatSpec))

        // Blocked: dangerous extensions even when MIME is octet-stream or text/plain
        assertFalse(WebFileChooser.isAllowedSelection("content", "application/octet-stream", "evil.html", chatSpec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "application/octet-stream", "icon.svg", chatSpec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "application/octet-stream", "app.apk", chatSpec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "application/octet-stream", "run.sh", chatSpec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "application/octet-stream", "noext", chatSpec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "application/octet-stream", null, chatSpec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "text/plain", "spoof.html", chatSpec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "text/plain", "spoof.svg", chatSpec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "text/plain", "spoof.js", chatSpec))

        // Blocked: forbidden MIME types
        assertFalse(WebFileChooser.isAllowedSelection("content", "image/svg+xml", "vector.png", chatSpec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "text/html", "page.txt", chatSpec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "application/javascript", "code.txt", chatSpec))

        // Blocked: non-content schemes
        assertFalse(WebFileChooser.isAllowedSelection("file", "image/png", "photo.png", chatSpec))
        assertFalse(WebFileChooser.isAllowedSelection("https", "image/png", "photo.png", chatSpec))
        assertFalse(WebFileChooser.isAllowedSelection(null, "image/png", "photo.png", chatSpec))
    }

    @Test
    fun extractsSingleAndMultipleUrisRespectingModeAndDeduplicating() {
        val u1 = Uri.parse("content://com.android.providers.downloads.documents/document/1")
        val u2 = Uri.parse("content://com.android.providers.downloads.documents/document/2")
        val u3 = Uri.parse("content://com.android.providers.downloads.documents/document/3")

        // Cancelled returns empty
        assertEquals(
            emptyList<Uri>(),
            WebFileChooser.extractSelectedUris(Activity.RESULT_CANCELED, Intent().setData(u1), allowMultiple = true),
        )

        // Single selection via data.data
        assertEquals(
            listOf(u1),
            WebFileChooser.extractSelectedUris(Activity.RESULT_OK, Intent().setData(u1), allowMultiple = true),
        )

        // Multi-selection via clipData + duplicate in data.data
        val clip = ClipData.newRawUri("files", u1).apply {
            addItem(ClipData.Item(u2))
            addItem(ClipData.Item(u3))
        }
        val multiIntent = Intent().apply {
            data = u1
            clipData = clip
        }
        assertEquals(
            listOf(u1, u2, u3),
            WebFileChooser.extractSelectedUris(Activity.RESULT_OK, multiIntent, allowMultiple = true),
        )
        // Single mode caps to first URI even if clipData contains more
        assertEquals(
            listOf(u1),
            WebFileChooser.extractSelectedUris(Activity.RESULT_OK, multiIntent, allowMultiple = false),
        )
    }

    @Test
    fun pendingSlotReleasesCallbacksOnCancelOverlapOwnerMismatchAndAbort() {
        val spec = WebFileChooser.parseRequest(
            WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE,
            arrayOf("image/*,application/pdf"),
            isCaptureEnabled = false,
        )!!
        val slot = PendingFileChooserSlot<String, List<String>>()

        // 1. Cancel delivers null exactly once
        val firstResults = mutableListOf<List<String>?>()
        slot.begin("ownerA", spec) { firstResults += it }
        assertTrue(slot.isPending)
        slot.cancel()
        slot.cancel() // idempotent
        assertFalse(slot.isPending)
        assertEquals(listOf<List<String>?>(null), firstResults)

        // 2. Overlapping begin releases previous callback with null so WebView cannot wedge
        val staleResults = mutableListOf<List<String>?>()
        val freshResults = mutableListOf<List<String>?>()
        slot.begin("ownerA", spec) { staleResults += it }
        slot.begin("ownerA", spec) { freshResults += it }
        assertEquals(listOf<List<String>?>(null), staleResults)
        assertTrue(freshResults.isEmpty())

        // 3. Cancel for a different owner does not disturb active owner
        slot.cancel(forOwner = "ownerB")
        assertTrue(slot.isPending)
        slot.complete(expectedOwner = "ownerA", result = listOf("u1", "u2"))
        assertFalse(slot.isPending)
        assertEquals(listOf<List<String>?>(listOf("u1", "u2")), freshResults)

        // 4. Owner mismatch on complete delivers null instead of leaking URIs to wrong WebView
        val mismatchResults = mutableListOf<List<String>?>()
        slot.begin("ownerA", spec) { mismatchResults += it }
        slot.complete(expectedOwner = "ownerB", result = listOf("u1"))
        assertEquals(listOf<List<String>?>(null), mismatchResults)

        // 5. abortWithoutDelivery clears state without calling callback (for launch failure returning false)
        var calledOnAbort = false
        slot.begin("ownerA", spec) { calledOnAbort = true }
        slot.abortWithoutDelivery()
        assertFalse(slot.isPending)
        assertFalse(calledOnAbort)
    }
}
