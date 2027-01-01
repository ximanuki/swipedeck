package com.ximanuki.swipedeck.ui

import android.graphics.Paint
import android.graphics.Rect
import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.text.style.BaselineShift
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.ximanuki.swipedeck.R
import java.util.concurrent.atomic.AtomicBoolean

enum class AttachSource { CAMERA, PHOTOS, VIDEOS, FILES }

/** Where one tap on the page's "attach" button has got to. */
internal sealed interface AttachSheetState {
    data object Hidden : AttachSheetState
    data class Choosing(val cameraAvailable: Boolean) : AttachSheetState
    data object RequestingCameraPermission : AttachSheetState
    data object CameraPermissionDenied : AttachSheetState

    /** The camera, a picker or the Files app covers the screen. */
    data object LaunchingExternal : AttachSheetState

    /** Files are being read and converted. [cancelled] also tells one run from the next. */
    data class Processing(val cancelled: AtomicBoolean, val dialogVisible: Boolean = false) : AttachSheetState
}

/** Everything the attach flow draws over the deck. */
@Composable
internal fun AttachOverlay(
    state: AttachSheetState,
    japanese: Boolean,
    onPick: (AttachSource) -> Unit,
    onDismissSheet: () -> Unit,
    onOpenSettings: () -> Unit,
    onCancel: () -> Unit,
) {
    // The deck's language, not the phone's, picks between Japanese and Chinese shapes of a kanji.
    val textStyle = LocalTextStyle.current.copy(localeList = LocaleList(if (japanese) "ja" else "en"))
    CompositionLocalProvider(LocalTextStyle provides textStyle) {
        when (state) {
            is AttachSheetState.Choosing -> AttachChooserSheet(state.cameraAvailable, japanese, onPick, onDismissSheet)
            AttachSheetState.CameraPermissionDenied -> CameraDeniedDialog(japanese, onOpenSettings, onCancel)
            is AttachSheetState.Processing -> {
                // From the first frame: a tap on the page's Send now would send the message without its attachments.
                TouchBlocker()
                BackHandler(onBack = onCancel)
                if (state.dialogVisible) ProcessingDialog(japanese, onCancel)
            }
            AttachSheetState.Hidden,
            AttachSheetState.RequestingCameraPermission,
            AttachSheetState.LaunchingExternal,
            -> Unit
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AttachChooserSheet(
    cameraAvailable: Boolean,
    japanese: Boolean,
    onPick: (AttachSource) -> Unit,
    onDismiss: () -> Unit,
) {
    val palette = LocalSmokedSlate.current
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = palette.card,
        contentColor = palette.inkPrimary,
        tonalElevation = 0.dp,
        scrimColor = Color(0x99000000),
        dragHandle = { BottomSheetDefaults.DragHandle(color = palette.borderStrong) },
        modifier = Modifier.testTag("attach-sheet"),
    ) {
        Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding().padding(bottom = 28.dp)) {
            Text(
                text = text(japanese, R.string.attach_title_ja, R.string.attach_title_en),
                fontSize = 17.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, top = 4.dp, bottom = 14.dp),
            )
            HorizontalDivider(thickness = 1.dp, color = palette.border)
            Spacer(Modifier.height(6.dp))
            if (cameraAvailable) {
                SourceRow(
                    icon = R.drawable.ic_attach_camera,
                    label = text(japanese, R.string.attach_camera_ja, R.string.attach_camera_en),
                    tag = "attach-camera",
                ) { onPick(AttachSource.CAMERA) }
            }
            SourceRow(
                icon = R.drawable.ic_attach_photos,
                label = text(japanese, R.string.attach_photos_ja, R.string.attach_photos_en),
                tag = "attach-photos",
            ) { onPick(AttachSource.PHOTOS) }
            SourceRow(
                icon = R.drawable.ic_attach_videos,
                label = text(japanese, R.string.attach_videos_ja, R.string.attach_videos_en),
                tag = "attach-videos",
            ) { onPick(AttachSource.VIDEOS) }
            SourceRow(
                icon = R.drawable.ic_attach_files,
                label = text(japanese, R.string.attach_files_ja, R.string.attach_files_en),
                tag = "attach-files",
            ) { onPick(AttachSource.FILES) }
        }
    }
}

@Composable
private fun SourceRow(
    @DrawableRes icon: Int,
    label: String,
    tag: String,
    onClick: () -> Unit,
) {
    val palette = LocalSmokedSlate.current
    Row(
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 56.dp)
            .padding(horizontal = 24.dp, vertical = 7.dp)
            .testTag(tag),
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier.size(38.dp).clip(RoundedCornerShape(12.dp)).background(palette.well),
        ) {
            Icon(
                painter = painterResource(icon),
                contentDescription = null,
                tint = palette.inkPrimary,
                modifier = Modifier.size(20.dp),
            )
        }
        Text(text = label, fontSize = 16.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun CameraDeniedDialog(japanese: Boolean, onOpenSettings: () -> Unit, onClose: () -> Unit) {
    val palette = LocalSmokedSlate.current
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = palette.card,
            border = BorderStroke(1.dp, palette.border),
            modifier = Modifier
                .padding(horizontal = 24.dp)
                .widthIn(max = 360.dp)
                .fillMaxWidth()
                .testTag("attach-camera-denied"),
        ) {
            Column(Modifier.padding(24.dp)) {
                Text(
                    text = text(japanese, R.string.attach_camera_denied_title_ja, R.string.attach_camera_denied_title_en),
                    color = palette.inkPrimary,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                )
                Spacer(Modifier.height(10.dp))
                Text(
                    text = text(japanese, R.string.attach_camera_denied_text_ja, R.string.attach_camera_denied_text_en),
                    color = palette.inkSecondary,
                    fontSize = 14.sp,
                    lineHeight = 21.sp,
                )
                Spacer(Modifier.height(22.dp))
                Row(
                    horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.End),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    TextButton(onClick = onClose, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(
                            text = text(japanese, R.string.attach_close_ja, R.string.attach_close_en),
                            color = palette.inkSecondary,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                    Button(
                        onClick = onOpenSettings,
                        shape = RoundedCornerShape(999.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = palette.ctaBg, contentColor = palette.ctaInk),
                        contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp),
                        modifier = Modifier.heightIn(min = 48.dp),
                    ) {
                        Text(
                            text = text(japanese, R.string.attach_open_settings_ja, R.string.attach_open_settings_en),
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ProcessingDialog(japanese: Boolean, onCancel: () -> Unit) {
    val palette = LocalSmokedSlate.current
    Dialog(
        onDismissRequest = onCancel,
        properties = DialogProperties(dismissOnClickOutside = false, usePlatformDefaultWidth = false),
    ) {
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = palette.card,
            border = BorderStroke(1.dp, palette.border),
            modifier = Modifier
                .padding(horizontal = 24.dp)
                .widthIn(max = 340.dp)
                .fillMaxWidth()
                .testTag("attach-processing"),
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 14.dp),
            ) {
                CircularProgressIndicator(
                    color = palette.inkPrimary,
                    trackColor = palette.border,
                    strokeWidth = 2.5.dp,
                    modifier = Modifier.size(20.dp),
                )
                Text(
                    text = text(japanese, R.string.attach_processing_ja, R.string.attach_processing_en)
                        .let { if (japanese) centerEllipsis(it) else AnnotatedString(it) },
                    color = palette.inkPrimary,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Medium,
                    modifier = Modifier.weight(1f),
                )
                OutlinedButton(
                    onClick = onCancel,
                    shape = RoundedCornerShape(999.dp),
                    border = BorderStroke(1.dp, palette.borderStrong),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = palette.inkPrimary),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Text(
                        text = text(japanese, R.string.attach_cancel_ja, R.string.attach_cancel_en),
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }
        }
    }
}

/**
 * Japanese sets "…" at mid-height, but Android draws it with the Latin font, on the baseline, whatever the locale.
 * The lift is measured, so a phone whose font already centers it is left alone.
 */
private fun centerEllipsis(text: String): AnnotatedString {
    val paint = Paint().apply { textSize = 1000f }
    val ink = Rect().also { paint.getTextBounds("…", 0, 1, it) }
    // A kanji's middle is 0.38em above the baseline. BaselineShift counts in ascents.
    val lift = BaselineShift((380f + ink.exactCenterY()) / -paint.ascent())
    return buildAnnotatedString {
        for (char in text) if (char == '…') withStyle(SpanStyle(baselineShift = lift)) { append(char) } else append(char)
    }
}

/** Invisible, and above the WebView: it takes every touch so that none reaches the page. */
@Composable
private fun TouchBlocker() {
    Box(
        Modifier
            .fillMaxSize()
            .testTag("attach-touch-blocker")
            .pointerInput(Unit) {
                awaitPointerEventScope {
                    while (true) awaitPointerEvent().changes.forEach { it.consume() }
                }
            },
    )
}

/** The deck's own language, which may differ from the phone's. */
@Composable
private fun text(japanese: Boolean, @StringRes ja: Int, @StringRes en: Int): String =
    stringResource(if (japanese) ja else en)
