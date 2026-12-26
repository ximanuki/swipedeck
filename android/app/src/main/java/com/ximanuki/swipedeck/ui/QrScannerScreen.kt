package com.ximanuki.swipedeck.ui

import android.Manifest
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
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
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import com.ximanuki.swipedeck.QrUrlResult
import com.ximanuki.swipedeck.QrUrlSanitizer
import java.util.EnumMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 1-second offline QR scanner built with CameraX + pure Java ZXing (`com.google.zxing:core`).
 * Zero Play Services / ML Kit dependencies.
 */
@Composable
fun QrScannerScreen(
    onUrlScanned: (String) -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val palette = LocalSmokedSlate.current

    var hasCameraPermission by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED,
        )
    }
    var permissionRequested by remember { mutableStateOf(false) }
    var scanError by remember { mutableStateOf<String?>(null) }

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        hasCameraPermission = granted
        permissionRequested = true
    }

    LaunchedEffect(Unit) {
        if (!hasCameraPermission && !permissionRequested) {
            permissionRequested = true
            permissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(Color(0xFF0D0E11))
            .testTag("qr-scanner-screen"),
    ) {
        if (hasCameraPermission) {
            CameraQrPreview(
                onRawTextDecoded = { raw ->
                    when (val result = QrUrlSanitizer.sanitize(raw)) {
                        is QrUrlResult.Valid -> {
                            scanError = null
                            onUrlScanned(result.canonicalOriginUrl)
                            true
                        }
                        is QrUrlResult.Invalid -> {
                            scanError = result.message
                            false
                        }
                    }
                },
                onCameraFailure = { msg ->
                    scanError = msg
                },
            )
            QrFramingOverlay(
                scanError = scanError,
                onBack = onBack,
            )
        } else {
            CameraPermissionFallback(
                palette = palette,
                onRequestPermission = {
                    permissionLauncher.launch(Manifest.permission.CAMERA)
                },
                onBack = onBack,
            )
        }
    }
}

@Composable
private fun CameraQrPreview(
    onRawTextDecoded: (String) -> Boolean,
    onCameraFailure: (String) -> Unit,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val mainHandler = remember { Handler(Looper.getMainLooper()) }
    val analysisExecutor = remember { Executors.newSingleThreadExecutor() }
    val accepted = remember { AtomicBoolean(false) }
    val disposed = remember { AtomicBoolean(false) }
    var boundProvider by remember { mutableStateOf<ProcessCameraProvider?>(null) }

    DisposableEffect(Unit) {
        onDispose {
            disposed.set(true)
            runCatching { boundProvider?.unbindAll() }
            analysisExecutor.shutdownNow()
        }
    }

    AndroidView(
        modifier = Modifier.fillMaxSize(),
        factory = { ctx ->
            val previewView = PreviewView(ctx).apply {
                scaleType = PreviewView.ScaleType.FILL_CENTER
            }
            val cameraProviderFuture = ProcessCameraProvider.getInstance(ctx)
            cameraProviderFuture.addListener(
                {
                    runCatching {
                        val cameraProvider = cameraProviderFuture.get()
                        if (disposed.get()) {
                            runCatching { cameraProvider.unbindAll() }
                            return@runCatching
                        }
                        boundProvider = cameraProvider

                        val preview = Preview.Builder().build().also {
                            it.surfaceProvider = previewView.surfaceProvider
                        }
                        val analysis = ImageAnalysis.Builder()
                            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                            .build()
                            .also { imageAnalysis ->
                                imageAnalysis.setAnalyzer(
                                    analysisExecutor,
                                    ZxingQrAnalyzer { decodedText ->
                                        if (accepted.get() || disposed.get()) return@ZxingQrAnalyzer
                                        mainHandler.post {
                                            if (accepted.get() || disposed.get()) return@post
                                            if (onRawTextDecoded(decodedText)) {
                                                accepted.set(true)
                                                runCatching { cameraProvider.unbindAll() }
                                            }
                                        }
                                    },
                                )
                            }

                        if (disposed.get()) {
                            runCatching { cameraProvider.unbindAll() }
                            return@runCatching
                        }
                        cameraProvider.unbindAll()
                        cameraProvider.bindToLifecycle(
                            lifecycleOwner,
                            CameraSelector.DEFAULT_BACK_CAMERA,
                            preview,
                            analysis,
                        )
                    }.onFailure { err ->
                        if (disposed.get()) return@onFailure
                        mainHandler.post {
                            if (disposed.get()) return@post
                            onCameraFailure(
                                "カメラを起動できません (${err.message ?: "Camera error"})",
                            )
                        }
                    }
                },
                ContextCompat.getMainExecutor(ctx),
            )
            previewView
        },
    )
}

@Composable
private fun QrFramingOverlay(
    scanError: String?,
    onBack: () -> Unit,
) {
    val frameColor = Color(0xFFF3F4F6)
    val scrim = Color(0x990D0E11)
    val cardBg = Color(0xE614161B)
    val border = Color(0xFF2B2E36)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        // Monochrome corner bracket viewfinder
        Box(
            modifier = Modifier
                .align(Alignment.Center)
                .size(252.dp),
        ) {
            Canvas(modifier = Modifier.fillMaxSize()) {
                val stroke = 3.5.dp.toPx()
                val corner = 30.dp.toPx()
                val w = size.width
                val h = size.height

                // Top-left
                drawLine(frameColor, Offset(0f, 0f), Offset(corner, 0f), stroke, StrokeCap.Round)
                drawLine(frameColor, Offset(0f, 0f), Offset(0f, corner), stroke, StrokeCap.Round)
                // Top-right
                drawLine(frameColor, Offset(w, 0f), Offset(w - corner, 0f), stroke, StrokeCap.Round)
                drawLine(frameColor, Offset(w, 0f), Offset(w, corner), stroke, StrokeCap.Round)
                // Bottom-left
                drawLine(frameColor, Offset(0f, h), Offset(corner, h), stroke, StrokeCap.Round)
                drawLine(frameColor, Offset(0f, h), Offset(0f, h - corner), stroke, StrokeCap.Round)
                // Bottom-right
                drawLine(frameColor, Offset(w, h), Offset(w - corner, h), stroke, StrokeCap.Round)
                drawLine(frameColor, Offset(w, h), Offset(w, h - corner), stroke, StrokeCap.Round)
            }
        }

        // Top Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .align(Alignment.TopCenter)
                .padding(horizontal = 20.dp, vertical = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(scrim)
                    .border(1.dp, border, RoundedCornerShape(999.dp))
                    .padding(horizontal = 12.dp, vertical = 6.dp),
            ) {
                Text(
                    text = "QR SCAN",
                    color = frameColor,
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 1.4.sp,
                )
            }

            OutlinedButton(
                onClick = onBack,
                shape = RoundedCornerShape(999.dp),
                border = BorderStroke(1.dp, border),
                colors = ButtonDefaults.outlinedButtonColors(
                    containerColor = cardBg,
                    contentColor = frameColor,
                ),
                modifier = Modifier.testTag("qr-back-btn"),
            ) {
                Text(
                    text = "閉じる / Close",
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
        }

        // Bottom Guidance & Inline Validation Error
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .align(Alignment.BottomCenter)
                .padding(horizontal = 20.dp, vertical = 28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (!scanError.isNullOrBlank()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(cardBg)
                        .border(1.dp, border, RoundedCornerShape(12.dp))
                        .padding(horizontal = 14.dp, vertical = 10.dp)
                        .testTag("qr-error-banner"),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        modifier = Modifier
                            .size(7.dp)
                            .clip(CircleShape)
                            .background(Color(0xFFD63626)),
                    )
                    Spacer(Modifier.width(10.dp))
                    Text(
                        text = scanError,
                        color = frameColor,
                        fontSize = 12.sp,
                        lineHeight = 17.sp,
                    )
                }
            }

            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(cardBg)
                    .border(1.dp, border, RoundedCornerShape(999.dp))
                    .padding(horizontal = 16.dp, vertical = 10.dp),
            ) {
                Text(
                    text = "PC 側の QR コードを枠内に合わせてください",
                    color = frameColor,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}

@Composable
private fun CameraPermissionFallback(
    palette: SmokedSlatePalette,
    onRequestPermission: () -> Unit,
    onBack: () -> Unit,
) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.canvas)
            .windowInsetsPadding(WindowInsets.safeDrawing)
            .padding(20.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(20.dp),
            color = palette.card,
            border = BorderStroke(1.dp, palette.border),
        ) {
            Column(
                modifier = Modifier.padding(22.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Text(
                    text = "CAMERA PERMISSION",
                    color = palette.inkMuted,
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 1.2.sp,
                )
                Text(
                    text = "カメラ権限が必要です",
                    color = palette.inkPrimary,
                    fontSize = 19.sp,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = "PC 側に表示された SwipeDuck 接続 QR コードを読み取るにはカメラへのアクセスを許可してください。権限なしでも URL の手入力で接続できます。",
                    color = palette.inkSecondary,
                    fontSize = 13.sp,
                    lineHeight = 19.sp,
                )
                Spacer(Modifier.height(2.dp))
                Button(
                    onClick = onRequestPermission,
                    shape = RoundedCornerShape(999.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = palette.ctaBg,
                        contentColor = palette.ctaInk,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .testTag("qr-request-permission-btn"),
                ) {
                    Text(
                        text = "カメラを許可する / Allow Camera",
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                OutlinedButton(
                    onClick = onBack,
                    shape = RoundedCornerShape(999.dp),
                    border = BorderStroke(1.dp, palette.borderStrong),
                    colors = ButtonDefaults.outlinedButtonColors(
                        contentColor = palette.inkPrimary,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(46.dp)
                        .testTag("qr-permission-back-btn"),
                ) {
                    Text(
                        text = "URL 手入力に戻る / Back",
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }
        }
    }
}

private class ZxingQrAnalyzer(
    private val onQrText: (String) -> Unit,
) : ImageAnalysis.Analyzer {

    private val reader = QRCodeReader()
    private val hints = EnumMap<DecodeHintType, Any>(DecodeHintType::class.java).apply {
        put(DecodeHintType.POSSIBLE_FORMATS, listOf(BarcodeFormat.QR_CODE))
        put(DecodeHintType.TRY_HARDER, true)
    }
    private var lastAnalyzedAtMs = 0L

    override fun analyze(image: ImageProxy) {
        val now = System.currentTimeMillis()
        if (now - lastAnalyzedAtMs < ANALYZE_INTERVAL_MS) {
            image.close()
            return
        }
        lastAnalyzedAtMs = now

        try {
            val width = image.width
            val height = image.height
            val yPlane = image.planes.firstOrNull() ?: return
            val yBytes = extractLumaPlane(yPlane, width, height)
            val source = PlanarYUVLuminanceSource(
                yBytes,
                width,
                height,
                0,
                0,
                width,
                height,
                false,
            )
            val bitmap = BinaryBitmap(HybridBinarizer(source))
            val result = reader.decode(bitmap, hints)
            val text = result?.text
            if (!text.isNullOrBlank()) {
                onQrText(text)
            }
        } catch (_: Exception) {
            // No QR code found in current frame; ignore and wait for next frame.
        } finally {
            reader.reset()
            image.close()
        }
    }

    private fun extractLumaPlane(plane: ImageProxy.PlaneProxy, width: Int, height: Int): ByteArray {
        val buffer = plane.buffer
        buffer.rewind()
        val rowStride = plane.rowStride
        val pixelStride = plane.pixelStride
        val output = ByteArray(width * height)

        if (pixelStride == 1 && rowStride == width) {
            buffer.get(output, 0, minOf(output.size, buffer.remaining()))
            return output
        }

        val rowBuffer = ByteArray(rowStride)
        var outOffset = 0
        for (row in 0 until height) {
            val remaining = buffer.remaining()
            if (remaining <= 0) break
            val bytesToRead = minOf(rowStride, remaining)
            buffer.get(rowBuffer, 0, bytesToRead)
            if (pixelStride == 1) {
                val copyLen = minOf(width, bytesToRead)
                System.arraycopy(rowBuffer, 0, output, outOffset, copyLen)
            } else {
                for (col in 0 until width) {
                    val srcIdx = col * pixelStride
                    if (srcIdx < bytesToRead) {
                        output[outOffset + col] = rowBuffer[srcIdx]
                    }
                }
            }
            outOffset += width
        }
        return output
    }

    companion object {
        private const val ANALYZE_INTERVAL_MS = 180L
    }
}
