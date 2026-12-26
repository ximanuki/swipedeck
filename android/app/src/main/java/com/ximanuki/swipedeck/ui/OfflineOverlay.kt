package com.ximanuki.swipedeck.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import com.ximanuki.swipedeck.LoadFailure
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun OfflineOverlay(
    serverUrl: String,
    failure: LoadFailure,
    japanese: Boolean,
    onRetry: () -> Unit,
    onChangeUrl: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val palette = LocalSmokedSlate.current
    val (headline, action) = when (failure) {
        LoadFailure.NETWORK -> if (japanese) "サーバーに接続できません" to
            "ネット接続と Tailscale を確認してください。接続が戻ると自動で開きます。"
        else "Can’t reach the server" to "Check your connection and Tailscale. The deck will open when the server is reachable."
        LoadFailure.SERVER -> if (japanese) "サーバーが応答できません" to
            "サーバーが起動しているか確認してください。自動で再試行します。"
        else "Server temporarily unavailable" to "Check that the server is running. We’ll retry automatically."
        LoadFailure.AUTH -> if (japanese) "アクセスが拒否されました" to
            "接続先とアクセス権を確認してから、もう一度お試しください。"
        else "Access denied" to "Check the server address and your access permissions before retrying."
        LoadFailure.CERTIFICATE -> if (japanese) "安全な接続を確認できません" to
            "端末の日時とサーバーの証明書を確認してください。"
        else "Can’t verify this connection" to "Check the device clock and the server certificate."
        LoadFailure.ADDRESS -> if (japanese) "接続先を確認してください" to
            "接続先を変更して、正しいサーバーのアドレスを入力してください。"
        else "Check the server address" to "Choose Change URL and enter the address of your SwipeDuck server."
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(palette.canvas)
            .windowInsetsPadding(WindowInsets.safeDrawing)
            .testTag("offline-overlay")
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(20.dp),
            color = palette.card,
            border = BorderStroke(1.dp, palette.border),
            shadowElevation = 0.dp,
        ) {
            Column(
                modifier = Modifier.padding(22.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    DuckieBrandMark(modifier = Modifier.size(26.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(palette.well)
                            .border(1.dp, palette.border, RoundedCornerShape(999.dp))
                            .padding(horizontal = 10.dp, vertical = 4.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(6.dp)
                                .clip(CircleShape)
                                .background(palette.signalRed),
                        )
                        Spacer(Modifier.width(6.dp))
                        Text(
                            text = "SwipeDuck",
                            color = palette.inkPrimary,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            letterSpacing = 1.sp,
                        )
                    }
                }

                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = headline,
                        color = palette.inkPrimary,
                        fontSize = 19.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = action,
                        color = palette.inkSecondary,
                        fontSize = 13.sp,
                        lineHeight = 19.sp,
                    )
                }

                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(palette.well)
                        .border(1.dp, palette.border, RoundedCornerShape(10.dp))
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                ) {
                    Text(
                        text = serverUrl,
                        color = palette.inkSecondary,
                        fontSize = 12.sp,
                        fontFamily = FontFamily.Monospace,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }

                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(
                        onClick = onRetry,
                        shape = RoundedCornerShape(999.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = palette.ctaBg,
                            contentColor = palette.ctaInk,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 50.dp)
                            .testTag("offline-retry-btn"),
                    ) {
                        Text(
                            text = if (japanese) "再読み込み" else "Retry",
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }

                    OutlinedButton(
                        onClick = onChangeUrl,
                        shape = RoundedCornerShape(999.dp),
                        border = BorderStroke(1.dp, palette.borderStrong),
                        colors = ButtonDefaults.outlinedButtonColors(
                            contentColor = palette.inkPrimary,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 46.dp)
                            .testTag("offline-change-url-btn"),
                    ) {
                        Text(
                            text = if (japanese) "接続先を変更" else "Change URL",
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
            }
        }
    }
}
