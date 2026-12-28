package com.example.ui.theme

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance

@Immutable
data class ArcodeSeed(
    val neutral: Color,
    val ink: Color,
    val primary: Color,
    val accent: Color,
    val success: Color,
    val warning: Color,
    val error: Color,
    val info: Color,
    val interactive: Color,
    val diffAdd: Color,
    val diffDelete: Color,
    val syntaxComment: Color,
    val syntaxKeyword: Color,
    val syntaxString: Color,
    val syntaxPrimitive: Color,
    val syntaxType: Color,
    val syntaxConstant: Color,
    val syntaxProperty: Color
)

@Immutable
data class ArcodeThemeDefinition(
    val id: String,
    val name: String,
    val light: ArcodeSeed,
    val dark: ArcodeSeed
)

@Immutable
data class ArcodePalette(
    val themeId: String,
    val themeName: String,
    val isDark: Boolean,
    val backgroundBase: Color,
    val backgroundStrong: Color,
    val backgroundWeak: Color,
    val backgroundWeaker: Color,
    val surfaceBase: Color,
    val surfaceRaised: Color,
    val surfaceInset: Color,
    val surfaceHover: Color,
    val borderBase: Color,
    val borderWeak: Color,
    val borderStrong: Color,
    val textStrong: Color,
    val textBase: Color,
    val textWeak: Color,
    val textWeaker: Color,
    val primary: Color,
    val onPrimary: Color,
    val accent: Color,
    val interactive: Color,
    val success: Color,
    val warning: Color,
    val error: Color,
    val info: Color,
    val diffAdd: Color,
    val diffAddBg: Color,
    val diffDelete: Color,
    val diffDeleteBg: Color,
    val syntaxComment: Color,
    val syntaxKeyword: Color,
    val syntaxString: Color,
    val syntaxPrimitive: Color,
    val syntaxType: Color,
    val syntaxConstant: Color,
    val syntaxProperty: Color
)

fun buildArcodePalette(def: ArcodeThemeDefinition, isDark: Boolean): ArcodePalette {
    val seed = if (isDark) def.dark else def.light
    val bgBase = seed.neutral
    val bgStrong = if (isDark) lerp(bgBase, Color.Black, 0.25f) else lerp(bgBase, Color.White, 0.65f)
    val bgWeak = if (isDark) lerp(bgBase, Color.White, 0.055f) else lerp(bgBase, Color.Black, 0.04f)
    val bgWeaker = if (isDark) lerp(bgBase, Color.White, 0.03f) else lerp(bgBase, Color.Black, 0.02f)
    val surfaceBase = if (isDark) lerp(bgBase, Color.White, 0.045f) else lerp(bgBase, Color.Black, 0.025f)
    val surfaceRaised = if (isDark) lerp(bgBase, Color.White, 0.08f) else lerp(bgBase, Color.White, 0.85f)
    val surfaceInset = if (isDark) lerp(bgBase, Color.Black, 0.22f) else lerp(bgBase, Color.Black, 0.055f)
    val surfaceHover = if (isDark) lerp(bgBase, Color.White, 0.11f) else lerp(bgBase, Color.Black, 0.07f)
    val borderWeak = if (isDark) lerp(bgBase, Color.White, 0.10f) else lerp(bgBase, Color.Black, 0.09f)
    val borderBase = if (isDark) lerp(bgBase, Color.White, 0.16f) else lerp(bgBase, Color.Black, 0.15f)
    val borderStrong = if (isDark) lerp(bgBase, Color.White, 0.28f) else lerp(bgBase, Color.Black, 0.26f)
    val textStrong = if (isDark) lerp(seed.ink, Color.White, 0.12f) else lerp(seed.ink, Color.Black, 0.15f)
    val textBase = lerp(seed.ink, bgBase, if (isDark) 0.22f else 0.18f)
    val textWeak = lerp(seed.ink, bgBase, if (isDark) 0.45f else 0.42f)
    val textWeaker = lerp(seed.ink, bgBase, if (isDark) 0.64f else 0.60f)
    val onPrimary = if (seed.primary.luminance() > 0.52f) Color(0xFF101012) else Color(0xFFFFFFFF)
    val diffAddBg = seed.diffAdd.copy(alpha = if (isDark) 0.18f else 0.14f)
    val diffDeleteBg = seed.diffDelete.copy(alpha = if (isDark) 0.18f else 0.14f)

    return ArcodePalette(
        themeId = def.id,
        themeName = def.name,
        isDark = isDark,
        backgroundBase = bgBase,
        backgroundStrong = bgStrong,
        backgroundWeak = bgWeak,
        backgroundWeaker = bgWeaker,
        surfaceBase = surfaceBase,
        surfaceRaised = surfaceRaised,
        surfaceInset = surfaceInset,
        surfaceHover = surfaceHover,
        borderBase = borderBase,
        borderWeak = borderWeak,
        borderStrong = borderStrong,
        textStrong = textStrong,
        textBase = textBase,
        textWeak = textWeak,
        textWeaker = textWeaker,
        primary = seed.primary,
        onPrimary = onPrimary,
        accent = seed.accent,
        interactive = seed.interactive,
        success = seed.success,
        warning = seed.warning,
        error = seed.error,
        info = seed.info,
        diffAdd = seed.diffAdd,
        diffAddBg = diffAddBg,
        diffDelete = seed.diffDelete,
        diffDeleteBg = diffDeleteBg,
        syntaxComment = seed.syntaxComment,
        syntaxKeyword = seed.syntaxKeyword,
        syntaxString = seed.syntaxString,
        syntaxPrimitive = seed.syntaxPrimitive,
        syntaxType = seed.syntaxType,
        syntaxConstant = seed.syntaxConstant,
        syntaxProperty = seed.syntaxProperty
    )
}

val LocalArcodePalette = staticCompositionLocalOf {
    buildArcodePalette(ArcodeThemes.all.first(), isDark = true)
}
