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
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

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
                .padding(horizontal = 20.dp, vertical = 20.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // Top Brand Header (C1 Stacked Aperture + SWIPEDECK wordmark)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 18.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    C1ApertureMark(modifier = Modifier.size(32.dp))
                    Spacer(Modifier.width(10.dp))
                    Text(
                        text = "SWIPEDECK",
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

            // Main Smoked Slate Card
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
                    modifier = Modifier.padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = "SERVER CONNECTION",
                            color = palette.inkMuted,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            letterSpacing = 1.2.sp,
                        )
                        Text(
                            text = "接続先サーバーを設定",
                            color = palette.inkPrimary,
                            fontSize = 20.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = "Tailscale HTTPS またはプライベート LAN の SWIPEDECK サーバー URL を入力して /api/health を確認します。",
                            color = palette.inkSecondary,
                            fontSize = 13.sp,
                            lineHeight = 19.sp,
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
                            .height(50.dp)
                            .testTag("connect-btn"),
                    ) {
                        Text(
                            text = if (isChecking) "確認中… / Checking…" else "接続して開く / Connect",
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }

                    if (canCancel) {
                        OutlinedButton(
                            onClick = onCancel,
                            enabled = !isChecking,
                            shape = RoundedCornerShape(999.dp),
                            border = BorderStroke(1.dp, palette.borderStrong),
                            colors = ButtonDefaults.outlinedButtonColors(
                                contentColor = palette.inkPrimary,
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(46.dp)
                                .testTag("cancel-setup-btn"),
                        ) {
                            Text(
                                text = "戻る / Back",
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Medium,
                            )
                        }
                    }
                }
            }

            Spacer(Modifier.height(16.dp))

            Text(
                text = "アイコン長押し「サーバー設定」からいつでも変更できます。",
                color = palette.inkMuted,
                fontSize = 12.sp,
                lineHeight = 17.sp,
                modifier = Modifier.padding(horizontal = 8.dp),
            )
        }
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
