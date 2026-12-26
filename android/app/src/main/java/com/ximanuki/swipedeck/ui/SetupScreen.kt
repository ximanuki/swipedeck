package com.ximanuki.swipedeck.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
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
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ximanuki.swipedeck.R

sealed class SetupStatus {
    data object Idle : SetupStatus()
    data object Checking : SetupStatus()
    data class Error(val message: String) : SetupStatus()
    data class Connected(val summary: String) : SetupStatus()
}

@Composable
fun SetupScreen(
    urlInput: String,
    onUrlChange: (String) -> Unit,
    status: SetupStatus,
    canCancel: Boolean,
    appVersion: String,
    onConnect: () -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
    onScanQr: () -> Unit = {},
    notificationsEnabled: Boolean = false,
    liveMonitorEnabled: Boolean = false,
    notificationPermissionDenied: Boolean = false,
    onToggleNotifications: (Boolean) -> Unit = {},
    onToggleLiveMonitor: (Boolean) -> Unit = {},
) {
    val palette = LocalSmokedSlate.current
    val isChecking = status is SetupStatus.Checking

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(palette.canvas)
            .windowInsetsPadding(WindowInsets.safeDrawing)
            .imePadding(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 18.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // Top Brand Header (Kid Duckie 01 + SwipeDuck wordmark)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    DuckieBrandMark(modifier = Modifier.size(30.dp))
                    Spacer(Modifier.width(10.dp))
                    Text(
                        text = stringResource(R.string.app_name),
                        color = palette.inkPrimary,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 1.6.sp,
                    )
                }
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(palette.well)
                        .border(1.dp, palette.border, RoundedCornerShape(999.dp))
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                ) {
                    Text(
                        text = "v$appVersion",
                        color = palette.inkSecondary,
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                    )
                }
            }

            // Main Smoked Slate Connection Card
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("setup-card"),
                shape = RoundedCornerShape(20.dp),
                color = palette.card,
                border = BorderStroke(1.dp, palette.border),
                shadowElevation = 0.dp,
            ) {
                Column(
                    modifier = Modifier.padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text(
                            text = "SERVER CONNECTION",
                            color = palette.inkMuted,
                            fontSize = 11.sp,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.SemiBold,
                            letterSpacing = 1.2.sp,
                        )
                        Text(
                            text = "接続先サーバーを設定",
                            color = palette.inkPrimary,
                            fontSize = 19.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = "Tailscale HTTPS またはプライベート LAN の URL を入力するか、PC 側の QR コードを読み取ります。",
                            color = palette.inkSecondary,
                            fontSize = 12.5.sp,
                            lineHeight = 18.sp,
                        )
                    }

                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = "サーバー URL / Server URL",
                            color = palette.inkSecondary,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                        )
                        OutlinedTextField(
                            value = urlInput,
                            onValueChange = onUrlChange,
                            enabled = !isChecking,
                            singleLine = true,
                            placeholder = {
                                Text(
                                    text = "https://your-host.ts.net:7443",
                                    color = palette.inkMuted,
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 13.sp,
                                )
                            },
                            textStyle = androidx.compose.ui.text.TextStyle(
                                color = palette.inkPrimary,
                                fontFamily = FontFamily.Monospace,
                                fontSize = 14.sp,
                            ),
                            keyboardOptions = KeyboardOptions(
                                keyboardType = KeyboardType.Uri,
                                imeAction = ImeAction.Done,
                                autoCorrectEnabled = false,
                            ),
                            keyboardActions = KeyboardActions(
                                onDone = { if (!isChecking) onConnect() },
                            ),
                            shape = RoundedCornerShape(12.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = palette.inkPrimary,
                                unfocusedBorderColor = palette.borderStrong,
                                focusedContainerColor = palette.well,
                                unfocusedContainerColor = palette.well,
                                disabledContainerColor = palette.well,
                                cursorColor = palette.inkPrimary,
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("server-url-input"),
                        )
                    }

                    when (status) {
                        is SetupStatus.Idle -> Unit
                        is SetupStatus.Checking -> {
                            StatusBanner(
                                palette = palette,
                                isError = false,
                                isChecking = true,
                                text = "接続を確認しています… (/api/health)",
                            )
                        }
                        is SetupStatus.Error -> {
                            StatusBanner(
                                palette = palette,
                                isError = true,
                                isChecking = false,
                                text = status.message,
                            )
                        }
                        is SetupStatus.Connected -> {
                            StatusBanner(
                                palette = palette,
                                isError = false,
                                isChecking = false,
                                text = status.summary,
                            )
                        }
                    }

                    Button(
                        onClick = onConnect,
                        enabled = !isChecking && urlInput.isNotBlank(),
                        shape = RoundedCornerShape(999.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = palette.ctaBg,
                            contentColor = palette.ctaInk,
                            disabledContainerColor = palette.well,
                            disabledContentColor = palette.inkMuted,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(48.dp)
                            .testTag("connect-btn"),
                    ) {
                        Text(
                            text = if (isChecking) "確認中… / Checking…" else "接続して開く / Connect",
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }

                    OutlinedButton(
                        onClick = onScanQr,
                        enabled = !isChecking,
                        shape = RoundedCornerShape(999.dp),
                        border = BorderStroke(1.dp, palette.borderStrong),
                        colors = ButtonDefaults.outlinedButtonColors(
                            containerColor = palette.well,
                            contentColor = palette.inkPrimary,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(46.dp)
                            .testTag("scan-qr-btn"),
                    ) {
                        QrGlyphIcon(
                            color = palette.inkPrimary,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            text = "QR コードを読み取る / Scan QR",
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }

                    if (canCancel) {
                        OutlinedButton(
                            onClick = onCancel,
                            enabled = !isChecking,
                            shape = RoundedCornerShape(999.dp),
                            border = BorderStroke(1.dp, palette.border),
                            colors = ButtonDefaults.outlinedButtonColors(
                                contentColor = palette.inkSecondary,
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(42.dp)
                                .testTag("cancel-setup-btn"),
                        ) {
                            Text(
                                text = "戻る / Back",
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Medium,
                            )
                        }
                    }
                }
            }

            Spacer(Modifier.height(12.dp))

            // Notifications & Live Monitor Card
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("notifications-card"),
                shape = RoundedCornerShape(20.dp),
                color = palette.card,
                border = BorderStroke(1.dp, palette.border),
                shadowElevation = 0.dp,
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = 18.dp, vertical = 14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = "NOTIFICATIONS",
                        color = palette.inkMuted,
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = 1.2.sp,
                    )

                    SettingToggleRow(
                        title = "通知を有効にする",
                        subtitle = "15分ごとに新着カードを確認して通知",
                        checked = notificationsEnabled,
                        enabled = !isChecking,
                        palette = palette,
                        testTag = "notifications-toggle",
                        onCheckedChange = onToggleNotifications,
                    )

                    HorizontalDivider(
                        thickness = 1.dp,
                        color = palette.border,
                    )

                    SettingToggleRow(
                        title = "リアルタイム監視 / 即時通知",
                        subtitle = "常駐 SSE 接続で新着を即時通知",
                        checked = notificationsEnabled && liveMonitorEnabled,
                        enabled = !isChecking && notificationsEnabled,
                        palette = palette,
                        testTag = "live-monitor-toggle",
                        onCheckedChange = onToggleLiveMonitor,
                    )

                    if (notificationPermissionDenied) {
                        StatusBanner(
                            palette = palette,
                            isError = true,
                            isChecking = false,
                            text = "Android の通知権限が拒否されています。端末の設定から SwipeDuck の通知を許可してください。",
                        )
                    }
                }
            }

            Spacer(Modifier.height(12.dp))

            Text(
                text = "アイコン長押し「サーバー設定」からいつでも変更できます。",
                color = palette.inkMuted,
                fontSize = 11.5.sp,
                lineHeight = 16.sp,
                modifier = Modifier.padding(horizontal = 8.dp),
            )
        }
    }
}

@Composable
private fun SettingToggleRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    enabled: Boolean,
    palette: SmokedSlatePalette,
    testTag: String,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .padding(end = 12.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = title,
                color = if (enabled) palette.inkPrimary else palette.inkMuted,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = subtitle,
                color = palette.inkMuted,
                fontSize = 11.5.sp,
                lineHeight = 16.sp,
            )
        }

        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            enabled = enabled,
            modifier = Modifier.testTag(testTag),
            colors = SwitchDefaults.colors(
                checkedThumbColor = palette.ctaInk,
                checkedTrackColor = palette.ctaBg,
                checkedBorderColor = palette.ctaBg,
                uncheckedThumbColor = palette.inkSecondary,
                uncheckedTrackColor = palette.well,
                uncheckedBorderColor = palette.borderStrong,
                disabledCheckedThumbColor = palette.inkMuted,
                disabledCheckedTrackColor = palette.well,
                disabledUncheckedThumbColor = palette.inkMuted,
                disabledUncheckedTrackColor = palette.well,
                disabledUncheckedBorderColor = palette.border,
            ),
        )
    }
}

@Composable
private fun QrGlyphIcon(
    color: Color,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier) {
        val stroke = Stroke(width = 1.6.dp.toPx())
        val w = size.width
        val h = size.height
        val box = w * 0.36f
        // Top-left finder
        drawRect(color = color, topLeft = Offset(0f, 0f), size = Size(box, box), style = stroke)
        // Top-right finder
        drawRect(color = color, topLeft = Offset(w - box, 0f), size = Size(box, box), style = stroke)
        // Bottom-left finder
        drawRect(color = color, topLeft = Offset(0f, h - box), size = Size(box, box), style = stroke)
        // Bottom-right data dots
        val dot = w * 0.14f
        drawRect(color = color, topLeft = Offset(w - box, h - box), size = Size(dot, dot))
        drawRect(color = color, topLeft = Offset(w - dot, h - dot), size = Size(dot, dot))
        drawRect(color = color, topLeft = Offset(w - box, h - dot), size = Size(dot, dot))
    }
}

@Composable
private fun StatusBanner(
    palette: SmokedSlatePalette,
    isError: Boolean,
    isChecking: Boolean,
    text: String,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(palette.well)
            .border(1.dp, palette.border, RoundedCornerShape(10.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp)
            .testTag(if (isError) "setup-error-banner" else "setup-status-banner"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (isChecking) {
            CircularProgressIndicator(
                modifier = Modifier.size(14.dp),
                strokeWidth = 2.dp,
                color = palette.inkPrimary,
            )
        } else {
            Box(
                modifier = Modifier
                    .size(7.dp)
                    .clip(CircleShape)
                    .background(if (isError) palette.signalRed else palette.inkPrimary),
            )
        }
        Spacer(Modifier.width(10.dp))
        Text(
            text = text,
            color = palette.inkPrimary,
            fontSize = 12.sp,
            lineHeight = 17.sp,
        )
    }
}
