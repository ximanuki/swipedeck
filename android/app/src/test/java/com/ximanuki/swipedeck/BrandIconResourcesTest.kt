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
import kotlin.math.hypot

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

    /** Approved Plan B art, held apart from the XML: `#` is a drawn cell. */
    private val grid = """
        ......................
        ......................
        .........#..##........
        ..........##..........
        .......######.........
        ......#......#........
        .....#........#.......
        ....##..#.....#.......
        ...####.#.....#.......
        ...####.......#..##...
        ....###.......#.#.#...
        ......#......#.#..#...
        .....#.......##...#...
        ....#......#...#..#...
        ....#......####..#....
        .....#...........#....
        ......#.........#.....
        .......#########......
        ........##..##........
        ......................
        ......................
        ......................
    """.trimIndent().lines()

    private fun drawn(x: Int, y: Int) = grid.getOrNull(y)?.getOrNull(x) == '#'

    /** Every pixel must be opaque inside a drawn cell and clear elsewhere, so nothing is soft or merged. */
    private fun assertRaster(id: Int, size: Int, cell: Int, left: Int, top: Int) {
        val image = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        requireNotNull(app.getDrawable(id)).apply { setBounds(0, 0, size, size) }.draw(Canvas(image))
        for (y in 0 until size) for (x in 0 until size) {
            val expected = if (drawn(Math.floorDiv(x - left, cell), Math.floorDiv(y - top, cell))) 255 else 0
            assertEquals("alpha at ($x, $y) of $size px", expected, Color.alpha(image.getPixel(x, y)))
        }
    }

    @Test
    fun bothMonochromeIconsShareTheWhitePlanBOutline() {
        for (name in listOf("ic_launcher_monochrome", "ic_notification_swipedeck")) {
            val path = paths(name).single()
            assertEquals("#FFFFFF", path.getAttribute("android:fillColor"))
            assertEquals("evenOdd", path.getAttribute("android:fillType"))
            assertEquals(name, PATH_22, path.getAttribute("android:pathData"))
        }
        assertEquals(73, grid.sumOf { row -> row.count { it == '#' } })
        for (y in 8..9) assertEquals("clear column between beak and eye in row $y", "###.", grid[y].substring(4, 8))
    }

    @Test
    fun notificationOutlineEyeBeakAndBothFeathersSurviveRasterization() {
        val path24 = Regex("M(\\d+),(\\d+)h(\\d+)v1h-\\d+z").findAll(PATH_24).flatMap {
            val (x, y, width) = it.destructured
            List(width.toInt()) { i -> x.toInt() + i to y.toInt() }
        }.toSet()
        val shifted = (0..23).flatMap { y -> (0..23).map { it to y } }.filter { (x, y) -> drawn(x - 1, y - 1) }.toSet()
        assertEquals("PATH_22 moved by (1, 1) is PATH_24", path24, shifted)
        for (scale in 1..4) assertRaster(R.drawable.ic_notification_swipedeck, 24 * scale, scale, scale, scale)
    }

    @Test
    fun launcherOutlineIsCrispCenteredAndInsideTheSafeZone() {
        // 128 px is the layer size inferred from Nothing OS; 576 px is 2 px per viewport unit.
        assertRaster(R.drawable.ic_launcher_monochrome, 128, 4, 20, 22)
        assertRaster(R.drawable.ic_launcher_monochrome, 576, 18, 90, 99)
        val corners = (0..22).flatMap { y -> (0..22).map { it to y } }
            .filter { (x, y) -> drawn(x, y) || drawn(x - 1, y) || drawn(x, y - 1) || drawn(x - 1, y - 1) }
            .map { (x, y) -> x * 9 + 45.0 to y * 9 + 49.5 }
        assertEquals(288.0, corners.minOf { it.first } + corners.maxOf { it.first }, 0.0)
        assertEquals(288.0, corners.minOf { it.second } + corners.maxOf { it.second }, 0.0)
        val radius = corners.maxOf { (x, y) -> hypot(x - 144, y - 144) }
        assertTrue("corner radius $radius stays in the 66dp safe zone", radius <= 88)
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

    private companion object {
        const val PATH_22 = "M9,2h1v1h-1z M12,2h2v1h-2z M10,3h2v1h-2z M7,4h6v1h-6z M6,5h1v1h-1z M13,5h1v1h-1z M5,6h1v1h-1z M14,6h1v1h-1z M4,7h2v1h-2z M8,7h1v1h-1z M14,7h1v1h-1z M3,8h4v1h-4z M8,8h1v1h-1z M14,8h1v1h-1z M3,9h4v1h-4z M14,9h1v1h-1z M17,9h2v1h-2z M4,10h3v1h-3z M14,10h1v1h-1z M16,10h1v1h-1z M18,10h1v1h-1z M6,11h1v1h-1z M13,11h1v1h-1z M15,11h1v1h-1z M18,11h1v1h-1z M5,12h1v1h-1z M13,12h2v1h-2z M18,12h1v1h-1z M4,13h1v1h-1z M11,13h1v1h-1z M15,13h1v1h-1z M18,13h1v1h-1z M4,14h1v1h-1z M11,14h4v1h-4z M17,14h1v1h-1z M5,15h1v1h-1z M17,15h1v1h-1z M6,16h1v1h-1z M16,16h1v1h-1z M7,17h9v1h-9z M8,18h2v1h-2z M12,18h2v1h-2z"
        const val PATH_24 = "M10,3h1v1h-1z M13,3h2v1h-2z M11,4h2v1h-2z M8,5h6v1h-6z M7,6h1v1h-1z M14,6h1v1h-1z M6,7h1v1h-1z M15,7h1v1h-1z M5,8h2v1h-2z M9,8h1v1h-1z M15,8h1v1h-1z M4,9h4v1h-4z M9,9h1v1h-1z M15,9h1v1h-1z M4,10h4v1h-4z M15,10h1v1h-1z M18,10h2v1h-2z M5,11h3v1h-3z M15,11h1v1h-1z M17,11h1v1h-1z M19,11h1v1h-1z M7,12h1v1h-1z M14,12h1v1h-1z M16,12h1v1h-1z M19,12h1v1h-1z M6,13h1v1h-1z M14,13h2v1h-2z M19,13h1v1h-1z M5,14h1v1h-1z M12,14h1v1h-1z M16,14h1v1h-1z M19,14h1v1h-1z M5,15h1v1h-1z M12,15h4v1h-4z M18,15h1v1h-1z M6,16h1v1h-1z M18,16h1v1h-1z M7,17h1v1h-1z M17,17h1v1h-1z M8,18h9v1h-9z M9,19h2v1h-2z M13,19h2v1h-2z"
    }
}
