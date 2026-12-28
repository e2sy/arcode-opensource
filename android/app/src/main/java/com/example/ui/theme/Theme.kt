package com.example.ui.theme

import android.app.Activity
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat

val ArcodeShapes = Shapes(
    extraSmall = RoundedCornerShape(2.dp),
    small = RoundedCornerShape(4.dp),
    medium = RoundedCornerShape(6.dp),
    large = RoundedCornerShape(8.dp),
    extraLarge = RoundedCornerShape(10.dp)
)

@Composable
fun ArcodeTheme(
    themeId: String = ArcodeThemes.DEFAULT_THEME_ID,
    colorSchemeMode: String = "dark",
    uiFontSize: Float = 14f,
    content: @Composable () -> Unit
) {
    val systemDark = isSystemInDarkTheme()
    val isDark = when (colorSchemeMode) {
        "light" -> false
        "dark" -> true
        else -> systemDark
    }
    val def = remember(themeId) { ArcodeThemes.findById(themeId) }
    val palette = remember(def, isDark) { buildArcodePalette(def, isDark) }
    val typography = remember(uiFontSize) { arcodeTypography(uiFontSize) }

    val colorScheme = remember(palette) {
        if (palette.isDark) {
            darkColorScheme(
                primary = palette.primary,
                onPrimary = palette.onPrimary,
                primaryContainer = palette.surfaceRaised,
                onPrimaryContainer = palette.textStrong,
                secondary = palette.interactive,
                onSecondary = palette.onPrimary,
                secondaryContainer = palette.backgroundWeak,
                onSecondaryContainer = palette.textBase,
                tertiary = palette.accent,
                background = palette.backgroundBase,
                onBackground = palette.textStrong,
                surface = palette.backgroundStrong,
                onSurface = palette.textStrong,
                surfaceVariant = palette.surfaceBase,
                onSurfaceVariant = palette.textWeak,
                outline = palette.borderBase,
                outlineVariant = palette.borderWeak,
                error = palette.error
            )
        } else {
            lightColorScheme(
                primary = palette.primary,
                onPrimary = palette.onPrimary,
                primaryContainer = palette.surfaceRaised,
                onPrimaryContainer = palette.textStrong,
                secondary = palette.interactive,
                onSecondary = palette.onPrimary,
                secondaryContainer = palette.backgroundWeak,
                onSecondaryContainer = palette.textBase,
                tertiary = palette.accent,
                background = palette.backgroundBase,
                onBackground = palette.textStrong,
                surface = palette.backgroundStrong,
                onSurface = palette.textStrong,
                surfaceVariant = palette.surfaceBase,
                onSurfaceVariant = palette.textWeak,
                outline = palette.borderBase,
                outlineVariant = palette.borderWeak,
                error = palette.error
            )
        }
    }

    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val window = (view.context as? Activity)?.window ?: return@SideEffect
            val insetsController = WindowCompat.getInsetsController(window, view)
            insetsController.isAppearanceLightStatusBars = !palette.isDark
            insetsController.isAppearanceLightNavigationBars = !palette.isDark
        }
    }

    CompositionLocalProvider(LocalArcodePalette provides palette) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = typography,
            shapes = ArcodeShapes,
            content = content
        )
    }
}
