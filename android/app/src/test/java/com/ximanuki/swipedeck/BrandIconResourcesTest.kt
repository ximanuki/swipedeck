package com.ximanuki.swipedeck

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BrandIconResourcesTest {
    private val app get() = RuntimeEnvironment.getApplication()

    @Test
    fun brandDrawablesInflate() {
        for (id in listOf(R.drawable.ic_notification_swipedeck, R.drawable.ic_shortcut_server, R.drawable.ic_brand_duckie)) {
            assertNotNull(app.resources.getResourceName(id), app.getDrawable(id))
        }
    }

    private fun paths(name: String): List<Element> {
        val xml = File("src/main/res/drawable/$name.xml")
        val nodes = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(xml).getElementsByTagName("path")
        return List(nodes.length) { nodes.item(it) as Element }
    }

    @Test
    fun notificationUsesOnlyTheWhiteLauncherSilhouetteWithEyeCutout() {
        val path = paths("ic_notification_swipedeck").single()
        assertEquals("#FFFFFF", path.getAttribute("android:fillColor"))
        assertEquals("evenOdd", path.getAttribute("android:fillType"))
        assertEquals(
            paths("ic_launcher_monochrome").single().getAttribute("android:pathData"),
            path.getAttribute("android:pathData"),
        )
    }

    @Test
    fun notificationEyeBeakAndBothFeathersSurviveRasterization() {
        val icon = requireNotNull(app.getDrawable(R.drawable.ic_notification_swipedeck))
        for (scale in 1..4) {
            val size = 24 * scale
            val image = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
            icon.setBounds(0, 0, size, size)
            icon.draw(Canvas(image))
            fun alpha(x: Int, y: Int) = Color.alpha(image.getPixel(x * scale, y * scale))
            assertEquals("eye at $size px", 0, alpha(8, 8))
            assertEquals("face at $size px", 255, alpha(10, 8))
            assertEquals("beak at $size px", 255, alpha(2, 10))
            assertTrue("first feather at $size px", alpha(10, 2) > 0)
            assertEquals("feather gap at $size px", 0, alpha(11, 2))
            assertEquals("second feather at $size px", 255, alpha(14, 2))
        }
    }

    @Test
    fun colorMarksReuseLauncherArtwork() {
        fun artwork(name: String) = paths(name).map { path ->
            listOf("fillColor", "fillType", "pathData").map { path.getAttribute("android:$it") }
        }
        val launcher = artwork("ic_launcher_foreground")
        assertEquals(launcher, artwork("ic_brand_duckie"))
        assertEquals("#F4F1EA", paths("ic_shortcut_server").first().getAttribute("android:fillColor"))
        assertEquals(launcher, artwork("ic_shortcut_server").drop(1))
    }

    @Test
    fun noLegacyBrandReferencesInMain() {
        val main = File("src/main")
        assertTrue(main.isDirectory)
        val legacy = Regex("C1ApertureMark|Stacked Aperture", RegexOption.IGNORE_CASE)
        val offenders = main.walkTopDown()
            .filter { it.isFile && it.extension in setOf("kt", "java", "xml") }
            .filter { legacy.containsMatchIn(it.readText()) }
            .toList()
        assertEquals(emptyList<File>(), offenders)
    }
}
