package com.rhive.telephony.widgets

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.graphics.Color
import androidx.glance.unit.ColorProvider
import com.rhive.telephony.ui.MainActivity

/**
 * Shared dark Obsidian/Magenta/Emerald ColorProviders for all 3 Pixel Glance Widgets.
 * Strictly text + solid ColorProvider shapes (ZERO heavy bitmaps inside `provideContent`).
 */
object GlanceRhiveColors {
    val Obsidian = ColorProvider(Color(0xFF09090B))
    val SurfaceDark = ColorProvider(Color(0xFF121217))
    val SurfaceElevated = ColorProvider(Color(0xFF1A1A22))
    val Magenta = ColorProvider(Color(0xFFEC028B))
    val MagentaContainer = ColorProvider(Color(0xFF3A0826))
    val Emerald = ColorProvider(Color(0xFF10B981))
    val EmeraldContainer = ColorProvider(Color(0xFF063224))
    val Amber = ColorProvider(Color(0xFFF59E0B))
    val AmberContainer = ColorProvider(Color(0xFF3B2605))
    val TextPrimary = ColorProvider(Color(0xFFFAFAFA))
    val TextSecondary = ColorProvider(Color(0xFFA1A1AA))
    val TextMuted = ColorProvider(Color(0xFF71717A))
    val White = ColorProvider(Color.White)
    val Black = ColorProvider(Color(0xFF09090B))
}

object GlanceDeepLinks {
    fun dialIntent(context: Context, phoneE164: String): Intent {
        val uri = Uri.Builder()
            .scheme("rhive")
            .authority("dial")
            .appendQueryParameter("phone", phoneE164)
            .build()
        return Intent(Intent.ACTION_VIEW, uri, context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
    }

    fun honeyDispatchIntent(context: Context, phoneE164: String? = null): Intent {
        val builder = Uri.Builder()
            .scheme("rhive")
            .authority("honey-dispatch")
        if (!phoneE164.isNullOrBlank()) {
            builder.appendQueryParameter("phone", phoneE164)
        }
        return Intent(Intent.ACTION_VIEW, builder.build(), context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
    }

    fun approvalsIntent(context: Context): Intent {
        return Intent(Intent.ACTION_VIEW, Uri.parse("rhive://approvals"), context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
    }

    fun activeCallIntent(context: Context): Intent {
        return Intent(Intent.ACTION_VIEW, Uri.parse("rhive://call"), context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
    }
}
