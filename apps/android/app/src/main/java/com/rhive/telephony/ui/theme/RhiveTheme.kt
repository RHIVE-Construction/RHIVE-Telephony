package com.rhive.telephony.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

object RhiveColors {
    val Obsidian = Color(0xFF09090B)
    val SurfaceDark = Color(0xFF121217)
    val SurfaceElevated = Color(0xFF1A1A22)
    val BorderSubtle = Color(0xFF27272F)
    val Magenta = Color(0xFFEC028B)
    val MagentaContainer = Color(0xFF3A0826)
    val Emerald = Color(0xFF10B981)
    val EmeraldContainer = Color(0xFF063224)
    val Amber = Color(0xFFF59E0B)
    val Crimson = Color(0xFFEF4444)
    val TextPrimary = Color(0xFFFAFAFA)
    val TextSecondary = Color(0xFFA1A1AA)
    val TextMuted = Color(0xFF71717A)
}

private val RhiveDarkColorScheme = darkColorScheme(
    primary = RhiveColors.Magenta,
    onPrimary = Color.White,
    primaryContainer = RhiveColors.MagentaContainer,
    onPrimaryContainer = Color(0xFFFFD8EC),
    secondary = RhiveColors.Emerald,
    onSecondary = RhiveColors.Obsidian,
    secondaryContainer = RhiveColors.EmeraldContainer,
    onSecondaryContainer = Color(0xFFD1FAE5),
    tertiary = RhiveColors.Amber,
    background = RhiveColors.Obsidian,
    onBackground = RhiveColors.TextPrimary,
    surface = RhiveColors.SurfaceDark,
    onSurface = RhiveColors.TextPrimary,
    surfaceVariant = RhiveColors.SurfaceElevated,
    onSurfaceVariant = RhiveColors.TextSecondary,
    outline = RhiveColors.BorderSubtle,
    error = RhiveColors.Crimson,
    onError = Color.White
)

private val RhiveTypography = Typography(
    headlineMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Bold,
        fontSize = 24.sp,
        lineHeight = 30.sp,
        letterSpacing = (-0.3).sp
    ),
    titleLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 18.sp,
        lineHeight = 24.sp
    ),
    titleMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 15.sp,
        lineHeight = 20.sp
    ),
    bodyMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 14.sp,
        lineHeight = 20.sp
    ),
    labelLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Bold,
        fontSize = 13.sp,
        lineHeight = 16.sp,
        letterSpacing = 0.4.sp
    ),
    labelSmall = TextStyle(
        fontFamily = FontFamily.Monospace,
        fontWeight = FontWeight.Medium,
        fontSize = 11.sp,
        lineHeight = 14.sp,
        letterSpacing = 0.5.sp
    )
)

@Composable
fun RhivePixelTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = RhiveDarkColorScheme,
        typography = RhiveTypography,
        content = content
    )
}
