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
import java.io.File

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

    /** The page and the app are released separately, so read the lists the page really asks with (#567). */
    @Test
    fun opensThePickerForEveryFileInputTheWebClientHas() {
        // The build expands both sheet inputs into the shipped HTML.
        val html = File("../../public/index.html").readText()
        val accepts = Regex("<input[^>]*type=\"file\"[^>]*>").findAll(html).associate { match ->
            val id = Regex("\\bid=\"([^\"]+)\"").find(match.value)!!.groupValues[1]
            id to Regex("\\baccept=\"([^\"]+)\"").find(match.value)!!.groupValues[1]
        }
        assertEquals(setOf("photoInput", "agentAttachInput", "commentAttachInput", "clarifyAttachInput"), accepts.keys)

        for ((id, accept) in accepts) {
            val tokens = accept.split(",")
            val spec = WebFileChooser.parseRequest(
                mode = WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE,
                acceptTypes = tokens.toTypedArray(),
                isCaptureEnabled = false,
            )
            assertNotNull("$id must open the file picker", spec)
            spec!!
            assertEquals(
                "$id must offer every extension it lists except .svg",
                tokens.filter { it.startsWith(".") && it != ".svg" }.toSet(),
                if (id == "photoInput") emptySet() else spec.allowedExtensions,
            )
            for (mime in tokens.filter { '/' in it && it != "image/svg+xml" }) {
                assertTrue("$id must offer $mime", mime in spec.pickerMimeTypes && mime in spec.allowedMimeTypes)
            }
            assertFalse("image/svg+xml" in spec.pickerMimeTypes)
            assertFalse(WebFileChooser.isAllowedSelection("content", "image/svg+xml", "icon.svg", spec))
        }
    }

    @Test
    fun onlyInputsForEverySourceOpenTheSheet() {
        val html = File("../../public/index.html").readText()
        val shown = Regex("<input[^>]*type=\"file\"[^>]*>").findAll(html).associate { match ->
            val id = Regex("\\bid=\"([^\"]+)\"").find(match.value)!!.groupValues[1]
            val accept = Regex("\\baccept=\"([^\"]+)\"").find(match.value)!!.groupValues[1]
            id to presentation(accept, multiple = Regex("\\bmultiple\\b").containsMatchIn(match.value))
        }
        assertEquals(
            mapOf(
                "photoInput" to FileChooserPresentation.DIRECT_DOCUMENT_PICKER,
                "agentAttachInput" to FileChooserPresentation.MULTI_ATTACH_SHEET,
                "commentAttachInput" to FileChooserPresentation.MULTI_ATTACH_SHEET,
                "clarifyAttachInput" to FileChooserPresentation.MULTI_ATTACH_SHEET,
            ),
            shown,
        )
    }

    private fun presentation(accept: String, multiple: Boolean) = WebFileChooser.presentationOf(
        WebFileChooser.parseRequest(
            mode = if (multiple) {
                WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE
            } else {
                WebChromeClient.FileChooserParams.MODE_OPEN
            },
            acceptTypes = arrayOf(accept),
            isCaptureEnabled = false,
        )!!,
    )

    @Test
    fun anInputMissingOneKindOfSourceGoesStraightToTheFilesApp() {
        val direct = FileChooserPresentation.DIRECT_DOCUMENT_PICKER
        assertEquals("agent icon", direct, presentation("image/png,image/jpeg,image/webp", multiple = false))
        assertEquals("one file only", direct, presentation("image/*,video/mp4,application/pdf", multiple = false))
        assertEquals("no videos", direct, presentation("image/*,application/pdf,text/plain", multiple = true))
        assertEquals("no documents", direct, presentation("image/*,video/mp4", multiple = true))
        assertEquals("no photos", direct, presentation("video/mp4,application/pdf", multiple = true))
        assertEquals("unknown types only", direct, presentation(".future", multiple = true))
    }

    /** More than the page takes would be dropped there without the app's own word about it. */
    @Test
    fun theLimitIsTheOneTheWebClientHas() {
        val shared = File("../../src/shared/agent-chat.ts").readText()
        val limit = Regex("CHAT_ATTACH_MAX_COUNT = (\\d+)").find(shared)!!.groupValues[1].toInt()
        assertEquals(limit, WebFileChooser.MAX_MULTI_SELECT_COUNT)
        assertEquals(6, WebFileChooser.MAX_MULTI_SELECT_COUNT)
    }

    @Test
    fun checksVideosByTypeAndSize() {
        fun check(mime: String?, name: String?, size: Long?) = WebFileChooser.checkVideo("content", mime, name, size)
        val limit = 52_428_800L
        for ((mime, name) in listOf("video/mp4" to "a.mp4", "video/quicktime" to "a.mov", "video/webm" to "a.webm")) {
            assertEquals(name, VideoCheck.ALLOWED, check(mime, name, limit))
            assertEquals(name, VideoCheck.TOO_LARGE, check(mime, name, limit + 1))
        }
        assertEquals("the server checks an unknown size", VideoCheck.ALLOWED, check("video/mp4", "a.mp4", null))
        assertEquals(VideoCheck.ALLOWED, check("application/octet-stream", "a.MOV", 1))
        assertEquals(VideoCheck.UNSUPPORTED, check("video/3gpp", "a.3gp", 1))
        assertEquals(VideoCheck.UNSUPPORTED, check("image/png", "a.mp4", 1))
        assertEquals(VideoCheck.UNSUPPORTED, check(null, null, 1))
        assertEquals(VideoCheck.UNSUPPORTED, check("video/mp4", "a.html", 1))
        assertEquals(VideoCheck.UNSUPPORTED, WebFileChooser.checkVideo("file", "video/mp4", "a.mp4", 1))
    }

    @Test
    fun checksPhotosIncludingHeic() {
        fun allowed(mime: String?, name: String?) = WebFileChooser.isAllowedPhoto("content", mime, name)
        for (type in listOf("png", "jpeg", "webp", "heic", "heif")) assertTrue(type, allowed("image/$type", "a.$type"))
        assertTrue(allowed("image/heic", null))
        assertTrue(allowed("application/octet-stream", "IMG_1.HEIC"))
        assertTrue(allowed(null, "a.jpg"))

        assertFalse(allowed("image/svg+xml", "a.png"))
        assertFalse(allowed("image/png", "a.svg"))
        assertFalse(allowed("image/heic", "a.html"))
        assertFalse(allowed("text/html", "a.heic"))
        assertFalse(allowed("image/gif", "a.gif"))
        assertFalse(allowed("application/pdf", "a.pdf"))
        assertFalse(allowed(null, null))
        assertFalse(WebFileChooser.isAllowedPhoto("file", "image/heic", "a.heic"))
    }

    /** HEIC is for the photo picker, which converts it. The page's own list stays what it is. */
    @Test
    fun theFilesAppIsNotWidenedToHeic() {
        val spec = WebFileChooser.parseRequest(
            mode = WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE,
            acceptTypes = arrayOf("image/*,video/mp4,application/pdf"),
            isCaptureEnabled = false,
        )!!
        assertFalse(WebFileChooser.isAllowedSelection("content", "image/heic", "a.heic", spec))
    }

    /** The self-updating build replaces main's file, and a folder missing there only fails on the phone. */
    @Test
    fun bothBuildsShareTheSameAttachmentFolders() {
        fun paths(sourceSet: String) = Regex("<cache-path\\s+name=\"([^\"]+)\"\\s+path=\"([^\"]+)\"")
            .findAll(File("src/$sourceSet/res/xml/file_paths.xml").readText())
            .associate { it.groupValues[1] to it.groupValues[2] }
        val main = paths("main")
        assertEquals("camera_captures/", main["camera_captures"])
        assertEquals("attach_processed/", main["attach_processed"])
        assertEquals(main, paths("selfDist") - "updates")
    }

    @Test
    fun leavesSvgAndUnknownTokensOutInsteadOfRefusingTheWholeRequest() {
        val spec = WebFileChooser.parseRequest(
            mode = WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE,
            acceptTypes = arrayOf("image/png,image/svg+xml,.svg,.zip,application/x-future"),
            isCaptureEnabled = false,
        )
        assertNotNull(spec)
        spec!!
        assertEquals(listOf("image/png"), spec.pickerMimeTypes)
        assertEquals(setOf("image/png"), spec.allowedMimeTypes)
        assertEquals(setOf(".png"), spec.allowedExtensions)
        assertFalse(WebFileChooser.isAllowedSelection("content", "application/octet-stream", "a.zip", spec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "application/x-future", "a.future", spec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "image/svg+xml", "icon.svg", spec))
    }

    @Test
    fun offersAllFilesWhenEveryTokenIsUnknownButStillBlocksDangerousOnes() {
        val spec = WebFileChooser.parseRequest(
            mode = WebChromeClient.FileChooserParams.MODE_OPEN,
            acceptTypes = arrayOf(".future", "application/x-future"),
            isCaptureEnabled = false,
        )
        assertNotNull(spec)
        spec!!
        val intent = WebFileChooser.buildOpenDocumentIntent(spec)
        assertEquals("*/*", intent.type)
        assertArrayEquals(arrayOf("*/*"), intent.getStringArrayExtra(Intent.EXTRA_MIME_TYPES))
        assertTrue(WebFileChooser.isAllowedSelection("content", "application/octet-stream", "a.future", spec))
        assertTrue(WebFileChooser.isAllowedSelection("content", "application/x-future", "a.future", spec))
        assertFalse(WebFileChooser.isAllowedSelection("file", "application/x-future", "a.future", spec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "application/octet-stream", "app.apk", spec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "image/svg+xml", "icon.svg", spec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "text/html", "page.future", spec))
    }

    @Test
    fun acceptsTheTypeNamesAndroidReportsForChatFormats() {
        val spec = WebFileChooser.parseRequest(
            mode = WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE,
            acceptTypes = arrayOf(".csv,.tsv,.yaml,.yml,.docx,.xlsx,.pptx,.mp4,.mov,.webm,.mp3,.m4a,.wav,.ai,.psd"),
            isCaptureEnabled = false,
        )
        assertNotNull(spec)
        spec!!
        val ooxml = "application/vnd.openxmlformats-officedocument"
        val allowed = listOf(
            "text/comma-separated-values" to "table.csv",
            "text/tab-separated-values" to "table.tsv",
            "application/x-yaml" to "conf.yaml",
            "application/octet-stream" to "conf.yml",
            "$ooxml.wordprocessingml.document" to "a.docx",
            "$ooxml.spreadsheetml.sheet" to "a.xlsx",
            "$ooxml.presentationml.presentation" to "a.pptx",
            "video/mp4" to "a.mp4",
            "video/quicktime" to "a.mov",
            "video/webm" to "a.webm",
            "audio/mpeg" to "a.mp3",
            "audio/x-m4a" to "a.m4a",
            "audio/x-wav" to "a.wav",
            "application/octet-stream" to "logo.ai",
            "image/x-photoshop" to "logo.psd",
        )
        for ((mime, name) in allowed) {
            assertTrue("$name ($mime)", WebFileChooser.isAllowedSelection("content", mime, name, spec))
        }
        assertFalse(WebFileChooser.isAllowedSelection("content", "application/zip", "a.zip", spec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "application/octet-stream", "a.apk", spec))
        assertFalse(WebFileChooser.isAllowedSelection("content", "text/html", "a.csv", spec))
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
            arrayOf("image/svg+xml", ".svg"),
            arrayOf("image/png", "image/*,*/*"),
            arrayOf("application/pdf", ".html"),
            arrayOf(".future", ".html"),
            arrayOf(".future", "*/*"),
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
