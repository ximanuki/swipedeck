package com.ximanuki.swipedeck

import android.app.Activity
import android.content.Intent
import android.webkit.MimeTypeMap
import android.webkit.WebView
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.shadow.api.Shadow
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowMimeTypeMap

/** #542: a file is saved under the name the picker shows, whatever type the server gave it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SavedNameTest {

    /** As a phone has it: its own names for CSV and WAV, and none for YAML. */
    private val deviceTypes = mapOf(
        "csv" to "text/comma-separated-values",
        "tsv" to "text/tab-separated-values",
        "md" to "text/markdown",
        "json" to "application/json",
        "txt" to "text/plain",
        "wav" to "audio/x-wav",
        "docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pdf" to "application/pdf",
        "png" to "image/png",
        "svg" to "image/svg+xml",
        "mp4" to "video/mp4",
        "zip" to "application/zip",
    )
    private val deviceExtensions = deviceTypes.entries.associate { (ext, type) -> type to ext } + ("text/csv" to "csv")

    /** The types a server or the page may name for a file of any kind, right or wrong. */
    private val givenTypes = listOf("text/plain", "application/octet-stream", "text/csv", "audio/wav", "image/png", "application/pdf", "")

    @Before
    fun setUp() {
        val shadow = Shadow.extract<ShadowMimeTypeMap>(MimeTypeMap.getSingleton())
        for ((ext, type) in deviceTypes) shadow.addExtensionMimeTypeMapping(ext, type)
    }

    /** What Android's document storage calls the new file (`FileUtils.splitFileName`). */
    private fun savedAs(intent: Intent): String {
        val type = intent.type!!
        val name = intent.getStringExtra(Intent.EXTRA_TITLE)!!
        val ext = name.substringAfterLast('.', "").ifEmpty { null }
        val typeOfName = ext?.let { deviceTypes[it.lowercase()] } ?: "application/octet-stream"
        val extOfType = if (type == "application/octet-stream") null else deviceExtensions[type]
        return if (type == typeOfName || ext == extOfType || extOfType == null) name else "$name.$extOfType"
    }

    private fun assertKept(name: String) {
        for (given in givenTypes) {
            val intent = AndroidMediaBridge.buildCreateDocumentIntent(name, given) { deviceTypes[it] }
            assertEquals("the name saved for $name as '$given'", name, savedAs(intent))
            val expected = deviceTypes[name.substringAfterLast('.').lowercase()] ?: "application/octet-stream"
            assertEquals("the type for $name as '$given'", expected, intent.type)
        }
    }

    @Test
    fun everyKindOfFileKeepsItsName() {
        for (ext in listOf("csv", "tsv", "md", "json", "yaml", "txt", "wav", "docx", "xlsx", "pdf", "png", "svg", "mp4")) {
            assertKept("visitors.$ext")
        }
    }

    @Test
    fun capitalsTwoDotsAndUnknownExtensionsKeepTheirName() {
        for (name in listOf("VISITORS.CSV", "a.b.csv", "a.txt.csv", "来場者.Csv", "design.ai", "a.custom")) assertKept(name)
    }

    @Test
    fun aNameWithoutAnExtensionGoesByItsTypeAsBefore() {
        val zip = AndroidMediaBridge.buildCreateDocumentIntent("archive", "application/zip") { deviceTypes[it] }
        assertEquals("application/zip", zip.type)
        val unknown = AndroidMediaBridge.buildCreateDocumentIntent("README", "application/octet-stream") { deviceTypes[it] }
        assertEquals("application/octet-stream", unknown.type)
        assertEquals("README", savedAs(unknown))
        // Here the name shown has got its extension from the type, so the device's own type for it counts.
        val csv = AndroidMediaBridge.buildCreateDocumentIntent("visitors", "text/csv") { deviceTypes[it] }
        assertEquals("text/comma-separated-values", csv.type)
        assertEquals("visitors.csv", savedAs(csv))
    }

    /** Both ways to the picker, with the device's real lookup: the viewer's save, and a file in the chat. */
    @Test
    fun bothWaysToThePickerAskTheDevice() {
        val origin = "http://127.0.0.1:9"
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val webView = WebView(activity).apply { loadUrl("$origin/") }
        val launched = mutableListOf<Intent>()
        fun bridge() = AndroidMediaBridge(
            context = activity,
            webViewProvider = { webView },
            configuredServerUrlProvider = { origin },
            onLaunchCreateDocument = { launched += it; true },
            onLaunchShareChooser = { true },
            onDownloadListenerFeedback = { _, _ -> },
            cookieProvider = { null },
        )
        val url = "/api/agent/attachment/0123456789abcdef0123456789abcdef"
        bridge().saveMedia("req1", url, "visitors.csv", "text/plain")
        bridge().handleDownloadListener(url, "attachment; filename=\"visitors.csv\"", "text/plain")
        assertEquals(listOf("visitors.csv", "visitors.csv"), launched.map(::savedAs))
        assertEquals(List(2) { "text/comma-separated-values" }, launched.map { it.type })
    }
}
