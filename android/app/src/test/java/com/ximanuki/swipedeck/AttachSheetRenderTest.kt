package com.ximanuki.swipedeck

import android.os.Looper
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import com.ximanuki.swipedeck.ui.AttachOverlay
import com.ximanuki.swipedeck.ui.AttachSheetState
import com.ximanuki.swipedeck.ui.LocalSmokedSlate
import com.ximanuki.swipedeck.ui.SwipedeckTheme
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt

/**
 * Draws every state of the attach flow at Nothing Phone (2a) size (412×915dp), and writes down the words each one
 * shows, read from the rendered screen, for a review that sees neither the code nor the tests.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w412dp-h915dp-port-420dpi")
@OptIn(ExperimentalRoborazziApi::class)
class AttachSheetRenderTest {

    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private class Shot(val name: String, val state: AttachSheetState, val dark: Boolean, val japanese: Boolean) {
        val file = "$name-${if (dark) "dark" else "light"}-${if (japanese) "ja" else "en"}.png"
    }

    @Test
    fun everyStateRendersAndItsWordsAreWrittenDown() {
        val sheet = AttachSheetState.Choosing(cameraAvailable = true)
        val noCamera = AttachSheetState.Choosing(cameraAvailable = false)
        val processing = AttachSheetState.Processing(AtomicBoolean(), dialogVisible = true)
        val shots = listOf(true, false).flatMap { dark -> listOf(true, false).map { Shot("sheet", sheet, dark, it) } } +
            listOf(
                "sheet-no-camera" to noCamera,
                "camera-denied" to AttachSheetState.CameraPermissionDenied,
                "processing" to processing,
            ).flatMap { (name, state) ->
                listOf(Shot(name, state, dark = true, japanese = true), Shot(name, state, dark = false, japanese = false))
            }

        val jade = File(System.getProperty("shots.dir") ?: "../.jade/android-shots").parentFile!!
        val dir = File(jade, "android-sheet-shots").apply { mkdirs() }
        val words = JSONObject()
        var shown by mutableStateOf(shots.first())
        compose.setContent {
            key(shown) {
                SwipedeckTheme(darkTheme = shown.dark) {
                    Deck()
                    AttachOverlay(shown.state, shown.japanese, onPick = {}, onDismissSheet = {}, onOpenSettings = {}, onCancel = {})
                }
            }
        }
        // The spinner never comes to rest, so time is moved by hand.
        compose.mainClock.autoAdvance = false
        for (shot in shots) {
            compose.runOnUiThread {
                shown = shot
                Snapshot.sendApplyNotifications()
            }
            // Frame by frame with layout in between: the sheet measures itself before it slides in.
            repeat(60) { frame ->
                compose.mainClock.advanceTimeByFrame()
                shadowOf(Looper.getMainLooper()).idle()
                if (frame == 0) compose.runOnUiThread(::showNavigationBar)
            }
            val texts = visibleTexts()
            for (text in texts) compose.onNodeWithText(text, useUnmergedTree = true).assertIsDisplayed()
            assertEquals(shot.file, expected(shot), texts)
            if (shot.state == AttachSheetState.CameraPermissionDenied && shot.japanese) {
                // The sentence turns between phrases, never inside a verb with "す。" left over.
                assertEquals(listOf("アプリの設定でカメラを", "許可すると写真を撮れます。"), lines(texts[1]))
            }
            val out = File(dir, shot.file)
            captureScreenRoboImage(out.absolutePath)
            assertTrue("${shot.file} should be a non-empty PNG", out.isFile && out.length() > 5_000)
            words.put(shot.file, JSONArray(texts))
        }
        File(jade, "android-sheet-texts.json").writeText(words.toString(2) + "\n")
    }

    /** Robolectric reports no system bars, so the sheet's own window is told of a 24dp gesture bar. */
    private fun showNavigationBar() {
        val window = ShadowDialog.getLatestDialog()!!.window!!
        val bar = Insets.of(0, 0, 0, (24 * window.context.resources.displayMetrics.density).roundToInt())
        val insets = WindowInsetsCompat.Builder().setInsets(WindowInsetsCompat.Type.navigationBars(), bar).build()
        ViewCompat.dispatchApplyWindowInsets(window.decorView.findViewById<ViewGroup>(android.R.id.content), insets)
    }

    private fun visibleTexts(): List<String> {
        fun SemanticsNode.texts(): List<String> =
            config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } + children.flatMap { it.texts() }
        return compose.onAllNodes(isRoot(), useUnmergedTree = true).fetchSemanticsNodes().flatMap { it.texts() }
    }

    private fun lines(text: String): List<String> {
        val layouts = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(text, useUnmergedTree = true)
            .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
        val layout = layouts.single()
        return (0 until layout.lineCount).map { text.substring(layout.getLineStart(it), layout.getLineEnd(it)) }
    }

    private fun expected(shot: Shot): List<String> = when (shot.state) {
        is AttachSheetState.Choosing ->
            if (shot.japanese) {
                listOf("添付を追加") + listOf("カメラ").filter { shot.state.cameraAvailable } +
                    listOf("写真", "動画", "ファイル")
            } else {
                listOf("Add attachments") + listOf("Camera").filter { shot.state.cameraAvailable } +
                    listOf("Photos", "Videos", "Files")
            }
        AttachSheetState.CameraPermissionDenied ->
            if (shot.japanese) {
                listOf("カメラの権限がオフです", "アプリの設定でカメラを許可すると写真を撮れます。", "閉じる", "設定を開く")
            } else {
                listOf("Camera access is off", "Allow access in app settings to take photos.", "Close", "Open settings")
            }
        else -> if (shot.japanese) listOf("準備中", "キャンセル") else listOf("Preparing", "Cancel")
    }

    /** Stands in for the page below: shapes only, so that every word in the picture is the app's own. */
    @Composable
    private fun Deck() {
        val palette = LocalSmokedSlate.current
        Column(
            verticalArrangement = Arrangement.spacedBy(14.dp, Alignment.Bottom),
            modifier = Modifier.fillMaxSize().background(palette.canvas).padding(horizontal = 16.dp, vertical = 28.dp),
        ) {
            val shape = RoundedCornerShape(18.dp)
            for ((width, height) in listOf(0.72f to 96.dp, 0.56f to 56.dp, 0.8f to 132.dp, 0.64f to 72.dp)) {
                Box(Modifier.fillMaxWidth(width).height(height).clip(shape).background(palette.card))
            }
            Box(Modifier.fillMaxWidth().height(56.dp).clip(shape).background(palette.well))
        }
    }
}
