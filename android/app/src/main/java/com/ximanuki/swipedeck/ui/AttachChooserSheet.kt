package com.ximanuki.swipedeck.ui

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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
        dragHandle = { BottomSheetDefaults.DragHandle(color = palette.borderStrong) },
        modifier = Modifier.testTag("attach-sheet"),
    ) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            Row(
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, bottom = 8.dp),
            ) {
                Text(
                    text = text(japanese, R.string.attach_title_ja, R.string.attach_title_en),
                    fontSize = 17.sp,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = text(japanese, R.string.attach_limit_ja, R.string.attach_limit_en),
                    color = palette.inkSecondary,
                    fontSize = 13.sp,
                )
            }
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
                note = text(japanese, R.string.attach_videos_limit_ja, R.string.attach_videos_limit_en),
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
    note: String? = null,
    onClick: () -> Unit,
) {
    val palette = LocalSmokedSlate.current
    Row(
        horizontalArrangement = Arrangement.spacedBy(18.dp),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = 56.dp)
            .padding(horizontal = 24.dp, vertical = 8.dp)
            .testTag(tag),
    ) {
        Icon(
            painter = painterResource(icon),
            contentDescription = null,
            tint = palette.inkPrimary,
            modifier = Modifier.size(24.dp),
        )
        Text(text = label, fontSize = 16.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
        if (note != null) Text(text = note, color = palette.inkSecondary, fontSize = 13.sp)
    }
}

@Composable
private fun CameraDeniedDialog(japanese: Boolean, onOpenSettings: () -> Unit, onClose: () -> Unit) {
    val palette = LocalSmokedSlate.current
    AlertDialog(
        onDismissRequest = onClose,
        properties = DialogProperties(usePlatformDefaultWidth = false),
        title = {
            Text(
                text = text(japanese, R.string.attach_camera_denied_title_ja, R.string.attach_camera_denied_title_en),
                fontSize = 19.sp,
                fontWeight = FontWeight.Bold,
            )
        },
        text = {
            Text(
                text = text(japanese, R.string.attach_camera_denied_text_ja, R.string.attach_camera_denied_text_en),
                fontSize = 14.sp,
                lineHeight = 21.sp,
            )
        },
        confirmButton = {
            DialogButton(text(japanese, R.string.attach_open_settings_ja, R.string.attach_open_settings_en), onOpenSettings)
        },
        dismissButton = {
            DialogButton(text(japanese, R.string.attach_close_ja, R.string.attach_close_en), onClose)
        },
        shape = RoundedCornerShape(20.dp),
        containerColor = palette.card,
        titleContentColor = palette.inkPrimary,
        textContentColor = palette.inkSecondary,
        tonalElevation = 0.dp,
        modifier = Modifier.padding(horizontal = 24.dp).testTag("attach-camera-denied"),
    )
}

@Composable
private fun ProcessingDialog(japanese: Boolean, onCancel: () -> Unit) {
    val palette = LocalSmokedSlate.current
    AlertDialog(
        onDismissRequest = onCancel,
        properties = DialogProperties(dismissOnClickOutside = false, usePlatformDefaultWidth = false),
        text = {
            Row(
                horizontalArrangement = Arrangement.spacedBy(16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CircularProgressIndicator(
                    color = palette.inkPrimary,
                    trackColor = palette.border,
                    strokeWidth = 2.5.dp,
                    modifier = Modifier.size(24.dp),
                )
                Text(
                    text = text(japanese, R.string.attach_processing_ja, R.string.attach_processing_en),
                    fontSize = 16.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
        },
        confirmButton = {
            DialogButton(text(japanese, R.string.attach_cancel_ja, R.string.attach_cancel_en), onCancel)
        },
        shape = RoundedCornerShape(20.dp),
        containerColor = palette.card,
        textContentColor = palette.inkPrimary,
        tonalElevation = 0.dp,
        modifier = Modifier.padding(horizontal = 24.dp).testTag("attach-processing"),
    )
}

@Composable
private fun DialogButton(label: String, onClick: () -> Unit) {
    TextButton(onClick = onClick, modifier = Modifier.heightIn(min = 48.dp)) {
        Text(text = label, color = LocalSmokedSlate.current.inkPrimary, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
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
