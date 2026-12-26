package com.ximanuki.swipedeck

import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.github.takahirom.roborazzi.captureRoboImage
import com.ximanuki.swipedeck.ui.OfflineOverlay
import com.ximanuki.swipedeck.ui.SetupScreen
import com.ximanuki.swipedeck.ui.SetupStatus
import com.ximanuki.swipedeck.ui.SwipedeckTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import kotlin.math.roundToInt

/**
 * Renders Smoked Slate Setup Screen (Dark, Light, Error) and Offline Overlay at Nothing Phone (2a)
 * portrait dimensions (412×915dp) with realistic punch-hole status bar & gesture bar insets,
 * asserting UI semantics and capturing PNGs to `.jade/android-shots/` for visual inspection.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w412dp-h915dp-port-420dpi")
class SetupUiRenderTest {

    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private fun renderAndCapture(
        filename: String,
        darkTheme: Boolean,
        assertions: () -> Unit,
        content: @Composable () -> Unit,
    ) {
        compose.setContent {
            SwipedeckTheme(darkTheme = darkTheme) {
                Box(Modifier.fillMaxSize()) {
                    content()
                    MockNothingPhoneBars(darkTheme = darkTheme)
                }
            }
        }
        compose.runOnUiThread {
            val activity = compose.activity
            WindowCompat.setDecorFitsSystemWindows(activity.window, false)
            val density = activity.resources.displayMetrics.density
            fun px(dp: Int) = (dp * density).roundToInt()
            val insets = WindowInsetsCompat.Builder()
                .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, px(36), 0, 0))
                .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 0, px(24)))
                .setVisible(WindowInsetsCompat.Type.statusBars(), true)
                .setVisible(WindowInsetsCompat.Type.navigationBars(), true)
                .build()
            val rootView = activity.findViewById<ViewGroup>(android.R.id.content)
            ViewCompat.dispatchApplyWindowInsets(rootView.getChildAt(0), insets)
        }
        compose.waitForIdle()
        assertions()

        val dir = File(System.getProperty("shots.dir") ?: "../.jade/android-shots").apply { mkdirs() }
        val out = File(dir, filename)
        compose.onRoot().captureRoboImage(out.absolutePath)
        assertTrue("$filename should be non-empty PNG", out.isFile && out.length() > 5_000)
    }

    @Test
    fun setupScreenDarkRendersCleanly() {
        renderAndCapture(
            filename = "setup-dark.png",
            darkTheme = true,
            assertions = {
                compose.onNodeWithText("SwipeDuck").assertIsDisplayed()
                compose.onNodeWithText("接続先サーバーを設定").assertIsDisplayed()
                compose.onNodeWithTag("server-url-input").assertIsDisplayed()
                compose.onNodeWithTag("connect-btn").assertIsDisplayed()
            },
        ) {
            SetupScreen(
                urlInput = "https://your-host.ts.net:7443",
                onUrlChange = {},
                status = SetupStatus.Idle,
                canCancel = false,
                appVersion = "0.2.0",
                onConnect = {},
                onCancel = {},
            )
        }
    }

    @Test
    fun setupScreenLightRendersCleanly() {
        renderAndCapture(
            filename = "setup-light.png",
            darkTheme = false,
            assertions = {
                compose.onNodeWithText("SwipeDuck").assertIsDisplayed()
                compose.onNodeWithText("接続先サーバーを設定").assertIsDisplayed()
                compose.onNodeWithTag("connect-btn").assertIsDisplayed()
                compose.onNodeWithTag("cancel-setup-btn").assertIsDisplayed()
            },
        ) {
            SetupScreen(
                urlInput = "https://your-host.ts.net:7443",
                onUrlChange = {},
                status = SetupStatus.Idle,
                canCancel = true,
                appVersion = "0.2.0",
                onConnect = {},
                onCancel = {},
            )
        }
    }

    @Test
    fun setupScreenErrorStateRendersCleanly() {
        renderAndCapture(
            filename = "setup-error-dark.png",
            darkTheme = true,
            assertions = {
                compose.onNodeWithTag("setup-error-banner").assertIsDisplayed()
                compose.onNodeWithTag("connect-btn").assertIsDisplayed()
            },
        ) {
            SetupScreen(
                urlInput = "http://example.com",
                onUrlChange = {},
                status = SetupStatus.Error("http:// は localhost・LAN・Tailscale (100.64.0.0/10) のみ許可されます"),
                canCancel = false,
                appVersion = "0.2.0",
                onConnect = {},
                onCancel = {},
            )
        }
    }

    @Test
    fun offlineAddressErrorNamesTheServer() {
        compose.setContent {
            SwipedeckTheme(darkTheme = true) {
                OfflineOverlay(
                    serverUrl = "https://demo.example.org",
                    failure = LoadFailure.ADDRESS,
                    japanese = false,
                    onRetry = {},
                    onChangeUrl = {},
                )
            }
        }
        compose.onNodeWithText("your SwipeDuck server", substring = true).assertIsDisplayed()
    }

    @Test
    fun offlineOverlayDarkRendersCleanly() {
        renderAndCapture(
            filename = "offline-overlay-dark.png",
            darkTheme = true,
            assertions = {
                compose.onNodeWithTag("offline-overlay").assertIsDisplayed()
                compose.onNodeWithText("再読み込み").assertIsDisplayed()
                compose.onNodeWithText("接続先を変更").assertIsDisplayed()
            },
        ) {
            OfflineOverlay(
                serverUrl = "https://your-host.ts.net:7443",
                failure = LoadFailure.NETWORK,
                japanese = true,
                onRetry = {},
                onChangeUrl = {},
            )
        }
    }

    @Test
    fun offlineOverlayLightRendersCleanly() {
        renderAndCapture(
            filename = "offline-overlay-light.png",
            darkTheme = false,
            assertions = {
                compose.onNodeWithTag("offline-overlay").assertIsDisplayed()
                compose.onNodeWithText("再読み込み").assertIsDisplayed()
                compose.onNodeWithText("接続先を変更").assertIsDisplayed()
            },
        ) {
            OfflineOverlay(
                serverUrl = "https://your-host.ts.net:7443",
                failure = LoadFailure.SERVER,
                japanese = true,
                onRetry = {},
                onChangeUrl = {},
            )
        }
    }
}

@Composable
private fun MockNothingPhoneBars(darkTheme: Boolean) {
    val ink = if (darkTheme) Color(0xFFE8E8EA) else Color(0xFF1A1A1D)
    Box(Modifier.fillMaxSize()) {
        Box(
            Modifier
                .fillMaxWidth()
                .height(36.dp)
                .align(Alignment.TopCenter),
        ) {
            BasicText(
                text = "09:41",
                style = TextStyle(color = ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold),
                modifier = Modifier
                    .align(Alignment.CenterStart)
                    .padding(start = 22.dp),
            )
            // Nothing Phone (2a) center punch-hole camera
            Box(
                Modifier
                    .align(Alignment.Center)
                    .size(14.dp)
                    .clip(CircleShape)
                    .background(Color.Black),
            )
            BasicText(
                text = "5G  92%",
                style = TextStyle(color = ink, fontSize = 12.sp, fontWeight = FontWeight.Medium),
                modifier = Modifier
                    .align(Alignment.CenterEnd)
                    .padding(end = 20.dp),
            )
        }
        Box(
            Modifier
                .fillMaxWidth()
                .height(24.dp)
                .align(Alignment.BottomCenter),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier
                    .size(width = 108.dp, height = 4.dp)
                    .clip(RoundedCornerShape(2.dp))
                    .background(ink.copy(alpha = 0.75f)),
            )
        }
    }
}
