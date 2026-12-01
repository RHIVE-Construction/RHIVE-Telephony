package com.rhive.telephony.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import com.rhive.telephony.RhiveTelephonyApp
import com.rhive.telephony.data.WidgetStateSnapshot
import com.rhive.telephony.domain.SpeedDialContact

/**
 * Pixel Glance Widget #3: Quick Call Speed Dials + Dispatch Honey (4x1).
 *
 * - 1-tap VoIP speed dials (Kara, Main Office, Pinned Job) read from DataStore.
 * - Dedicated RHIVE Magenta `Dispatch Honey` launcher straight from the Pixel home screen.
 */
class QuickCallDispatchWidget : GlanceAppWidget() {

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val store = RhiveTelephonyApp.from(context).container.widgetStateStore
        val snapshot = store.getSnapshot()

        provideContent {
            QuickCallDispatchWidgetContent(context = context, snapshot = snapshot)
        }
    }
}

@Composable
private fun QuickCallDispatchWidgetContent(
    context: Context,
    snapshot: WidgetStateSnapshot
) {
    val dials = snapshot.speedDials.take(3)

    Row(
        modifier = GlanceModifier
            .fillMaxSize()
            .cornerRadius(20.dp)
            .background(GlanceRhiveColors.Obsidian)
            .padding(horizontal = 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        dials.forEach { contact ->
            SpeedDialPill(
                context = context,
                contact = contact,
                modifier = GlanceModifier.defaultWeight()
            )
            Spacer(modifier = GlanceModifier.width(6.dp))
        }

        // Dispatch Honey Primary Button
        Box(
            modifier = GlanceModifier
                .defaultWeight()
                .fillMaxSize()
                .cornerRadius(14.dp)
                .background(GlanceRhiveColors.Magenta)
                .clickable(actionStartActivity(GlanceDeepLinks.honeyDispatchIntent(context)))
                .padding(horizontal = 6.dp, vertical = 6.dp),
            contentAlignment = Alignment.Center
        ) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    text = "Dispatch",
                    style = TextStyle(
                        color = GlanceRhiveColors.White,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold
                    ),
                    maxLines = 1
                )
                Text(
                    text = "HONEY",
                    style = TextStyle(
                        color = GlanceRhiveColors.White,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold
                    ),
                    maxLines = 1
                )
            }
        }
    }
}

@Composable
private fun SpeedDialPill(
    context: Context,
    contact: SpeedDialContact,
    modifier: GlanceModifier
) {
    Box(
        modifier = modifier
            .fillMaxSize()
            .cornerRadius(14.dp)
            .background(GlanceRhiveColors.SurfaceElevated)
            .clickable(actionStartActivity(GlanceDeepLinks.dialIntent(context, contact.phoneE164)))
            .padding(horizontal = 6.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                text = contact.label,
                style = TextStyle(
                    color = GlanceRhiveColors.TextPrimary,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold
                ),
                maxLines = 1
            )
            Text(
                text = contact.subtitle,
                style = TextStyle(
                    color = if (contact.isPinnedJob) GlanceRhiveColors.Emerald else GlanceRhiveColors.TextMuted,
                    fontSize = 9.sp
                ),
                maxLines = 1
            )
        }
    }
}
