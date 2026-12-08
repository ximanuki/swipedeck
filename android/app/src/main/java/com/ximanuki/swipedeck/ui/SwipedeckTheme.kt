package com.ximanuki.swipedeck.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color

@Immutable
data class SmokedSlatePalette(
    val isDark: Boolean,
    val canvas: Color,
    val card: Color,
    val well: Color,
    val border: Color,
    val borderStrong: Color,
    val inkPrimary: Color,
    val inkSecondary: Color,
    val inkMuted: Color,
    val ctaBg: Color,
    val ctaInk: Color,
    val signalRed: Color,
)

val SmokedSlateDark = SmokedSlatePalette(
    isDark = true,
    canvas = Color(0xFF0D0E11),
    card = Color(0xFF14161B),
    well = Color(0xFF1D2027),
    border = Color(0xFF2B2E36),
    borderStrong = Color(0xFF414552),
    inkPrimary = Color(0xFFF3F4F6),
    inkSecondary = Color(0xFFB5BAC4),
    inkMuted = Color(0xFF848A96),
    ctaBg = Color(0xFFF3F4F6),
    ctaInk = Color(0xFF0D0E11),
    signalRed = Color(0xFFD63626),
)

val SmokedSlateLight = SmokedSlatePalette(
    isDark = false,
    canvas = Color(0xFFF4F4F2),
    card = Color(0xFFFFFFFF),
    well = Color(0xFFECECE9),
    border = Color(0xFFD2D2CE),
    borderStrong = Color(0xFFAEAEA8),
    inkPrimary = Color(0xFF14161B),
    inkSecondary = Color(0xFF46484F),
    inkMuted = Color(0xFF5E616A),
    ctaBg = Color(0xFF14161B),
    ctaInk = Color(0xFFF3F4F6),
    signalRed = Color(0xFFD63626),
)

val LocalSmokedSlate = staticCompositionLocalOf { SmokedSlateDark }

@Composable
fun SwipedeckTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    val palette = if (darkTheme) SmokedSlateDark else SmokedSlateLight
    val colorScheme = if (darkTheme) {
        darkColorScheme(
            primary = palette.ctaBg,
            onPrimary = palette.ctaInk,
            secondary = palette.inkSecondary,
            onSecondary = palette.canvas,
            background = palette.canvas,
            onBackground = palette.inkPrimary,
            surface = palette.card,
            onSurface = palette.inkPrimary,
            surfaceVariant = palette.well,
            onSurfaceVariant = palette.inkSecondary,
            outline = palette.border,
            outlineVariant = palette.borderStrong,
            error = palette.signalRed,
            onError = Color.White,
        )
    } else {
        lightColorScheme(
            primary = palette.ctaBg,
            onPrimary = palette.ctaInk,
            secondary = palette.inkSecondary,
            onSecondary = palette.card,
            background = palette.canvas,
            onBackground = palette.inkPrimary,
            surface = palette.card,
            onSurface = palette.inkPrimary,
            surfaceVariant = palette.well,
            onSurfaceVariant = palette.inkSecondary,
            outline = palette.border,
            outlineVariant = palette.borderStrong,
            error = palette.signalRed,
            onError = Color.White,
        )
    }

    CompositionLocalProvider(LocalSmokedSlate provides palette) {
        MaterialTheme(
            colorScheme = colorScheme,
            content = content,
        )
    }
}

/**
 * C1 Stacked Aperture brand emblem matching `public/favicon.svg` (32×32 coordinate grid).
 */
@Composable
fun C1ApertureMark(
    modifier: Modifier = Modifier,
    barColor: Color = LocalSmokedSlate.current.inkPrimary,
    dotColor: Color = LocalSmokedSlate.current.signalRed,
) {
    Canvas(modifier = modifier) {
        val sx = size.width / 32f
        val sy = size.height / 32f
        val r = CornerRadius(2.6f * sx, 2.6f * sy)

        drawRoundRect(
            color = barColor.copy(alpha = 0.34f),
            topLeft = Offset(4f * sx, 5.5f * sy),
            size = Size(18.5f * sx, 5.2f * sy),
            cornerRadius = r,
        )
        drawRoundRect(
            color = barColor,
            topLeft = Offset(10f * sx, 13.4f * sy),
            size = Size(18f * sx, 5.2f * sy),
            cornerRadius = r,
        )
        drawCircle(
            color = dotColor,
            radius = 2.5f * minOf(sx, sy),
            center = Offset(6.2f * sx, 16f * sy),
        )
        drawRoundRect(
            color = barColor.copy(alpha = 0.34f),
            topLeft = Offset(4f * sx, 21.3f * sy),
            size = Size(18.5f * sx, 5.2f * sy),
            cornerRadius = r,
        )
    }
}
