package com.israadev.nuxlauncher.ui.theme

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

/** Shared visual system based on the supplied TG Launcher dashboard reference. */
object NuxColors {
    // Emerald / teal accent used consistently across every launcher surface.
    val ForestGreen = Color(0xFF00BFA5)
    val MintGreen = Color(0xFF55F2D2)
    val SageGreen = Color(0xFF087F6B)
    val SoftLime = Color(0xFF102B2A)
    val LightGreen = Color(0x2600BFA5)

    // Charcoal-black panels and restrained borders from the reference image.
    val Background = Color(0xFF090A0D)
    val SurfaceWhite = Color(0xFF15171D)
    val SurfaceElevated = Color(0xFF1B1E26)
    val SurfaceInput = Color(0xFF101216)
    val DarkGray = Color(0xFFF4F5F7)
    val GrayNeutral = Color(0xFFA1A6B0)
    val LightGray = Color(0x26FFFFFF)
    val CardBorder = Color(0x263B414B)
    val ErrorRed = Color(0xFFF05261)
    val Amber = Color(0xFFF0B44D)
    val TextPrimary = Color(0xFFFFFFFF)

    // Legacy aliases retained so existing feature logic and screens keep compiling.
    val Mint = SoftLime
    val MintDark = MintGreen
    val ForestDark = DarkGray
    val ForestLight = GrayNeutral
    val ForestMuted = GrayNeutral
    val Cream = Background
    val Coral = ErrorRed
    val TextMuted = GrayNeutral
    val SuccessGreen = ForestGreen
    val SkyBlue = MintGreen
    val NeonBlue = ForestGreen
    val IceBlue = MintGreen
    val PremiumGold = Color(0xFFFFB020)
}

object NuxSizes {
    val BorderWidth = 1.dp
    val CornerRadius = 16.dp
    val CornerRadiusLarge = 20.dp
    val CornerRadiusSmall = 10.dp
    val ShadowOffset = 0.dp
    val BorderDefault = BorderStroke(BorderWidth, NuxColors.CardBorder)
    val ShapeDefault = RoundedCornerShape(CornerRadius)
    val ShapeLarge = RoundedCornerShape(CornerRadiusLarge)
    val ShapeSmall = RoundedCornerShape(CornerRadiusSmall)
}
