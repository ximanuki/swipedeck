package com.ximanuki.swipedeck

import android.view.ViewGroup
import android.widget.FrameLayout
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
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.github.takahirom.roborazzi.captureRoboImage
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
import java.util.TimeZone
import kotlin.math.roundToInt

/**
 * Roborazzi visual captures for Phase 1B (Setup with QR + notification toggles, and real
 * `SwipedeckWidgetProvider` RemoteViews in pending & empty states) saved to
 * `.jade/android-next-shots/`.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w412dp-h915dp-port-420dpi")
class NextVisualRenderTest {

    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private fun shotsDir(): File =
        File(System.getProperty("shots.next.dir") ?: "../.jade/android-next-shots").apply { mkdirs() }

    private fun renderPhoneScreen(
        filename: String,
        darkTheme: Boolean,
        assertions: () -> Unit,
        content: @Composable () -> Unit,
    ) {
        compose.setContent {
            SwipedeckTheme(darkTheme = darkTheme) {
                Box(Modifier.fillMaxSize()) {
                    content()
                    MockPhoneSystemBars(darkTheme = darkTheme)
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

        val out = File(shotsDir(), filename)
        compose.onRoot().captureRoboImage(out.absolutePath)
        assertTrue("$filename should be non-empty PNG", out.isFile && out.length() > 5_000)
    }

    @Test
    fun captureSetupQrDark() {
        renderPhoneScreen(
            filename = "setup-qr-dark.png",
            darkTheme = true,
            assertions = {
                compose.onNodeWithTag("scan-qr-btn").assertIsDisplayed()
                compose.onNodeWithTag("notifications-card").assertIsDisplayed()
                compose.onNodeWithTag("notifications-toggle").assertIsDisplayed()
                compose.onNodeWithTag("live-monitor-toggle").assertIsDisplayed()
                compose.onNodeWithText("QR コードを読み取る / Scan QR").assertIsDisplayed()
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
                onScanQr = {},
                notificationsEnabled = true,
                liveMonitorEnabled = true,
                onToggleNotifications = {},
                onToggleLiveMonitor = {},
            )
        }
    }

    @Test
    fun captureSetupQrLight() {
        renderPhoneScreen(
            filename = "setup-qr-light.png",
            darkTheme = false,
            assertions = {
                compose.onNodeWithTag("scan-qr-btn").assertIsDisplayed()
                compose.onNodeWithTag("notifications-card").assertIsDisplayed()
                compose.onNodeWithTag("notifications-toggle").assertIsDisplayed()
                compose.onNodeWithTag("live-monitor-toggle").assertIsDisplayed()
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
                onScanQr = {},
                notificationsEnabled = true,
                liveMonitorEnabled = false,
                onToggleNotifications = {},
                onToggleLiveMonitor = {},
            )
        }
    }

    @Test
    fun captureWidgetPendingDark() {
        val pendingPayload = SummaryPayload(
            ok = true,
            pendingCount = 2,
            urgentCount = 1,
            topCards = listOf(
                SummaryCard(
                    id = "189:e4068",
                    source = "orca",
                    bot = "Forge",
                    title = "本番リリース承認",
                    ask = "v0.3.0 を main へ反映しますか？",
                    irreversible = true,
                    expiresAt = null,
                    updatedAt = 1_767_260_460_000L,
                ),
            ),
            activeWork = emptyList(),
            serverTime = 1_767_260_460_000L,
        )
        val state = WidgetStateFormatter.format(
            payload = pendingPayload,
            lastUpdatedAtMs = 1_767_260_460_000L,
            hasServerConfigured = true,
            timeZone = TimeZone.getTimeZone("UTC"),
        )
        captureWidgetRemoteViews(
            filename = "widget-pending-dark.png",
            state = state,
        )
    }

    @Test
    fun captureWidgetEmptyDark() {
        val emptyPayload = SummaryPayload(
            ok = true,
            pendingCount = 0,
            urgentCount = 0,
            topCards = emptyList(),
            activeWork = emptyList(),
            serverTime = 1_767_260_460_000L,
        )
        val state = WidgetStateFormatter.format(
            payload = emptyPayload,
            lastUpdatedAtMs = 1_767_260_460_000L,
            hasServerConfigured = true,
            timeZone = TimeZone.getTimeZone("UTC"),
        )
        captureWidgetRemoteViews(
            filename = "widget-empty-dark.png",
            state = state,
        )
    }

    private fun captureWidgetRemoteViews(
        filename: String,
        state: WidgetDisplayState,
    ) {
        compose.setContent {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(Color(0xFF0D0E11))
                    .padding(horizontal = 18.dp, vertical = 22.dp),
                contentAlignment = Alignment.Center,
            ) {
                AndroidView(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(126.dp),
                    factory = { ctx ->
                        val container = FrameLayout(ctx)
                        val remoteViews = SwipedeckWidgetProvider.buildRemoteViews(ctx, state)
                        val inflated = remoteViews.apply(ctx, container)
                        container.addView(
                            inflated,
                            FrameLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT,
                            ),
                        )
                        container
                    },
                )
            }
        }
        compose.waitForIdle()
        val out = File(shotsDir(), filename)
        compose.onRoot().captureRoboImage(out.absolutePath)
        assertTrue("$filename should be non-empty PNG", out.isFile && out.length() > 2_000)
    }
}

@Composable
private fun MockPhoneSystemBars(darkTheme: Boolean) {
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
