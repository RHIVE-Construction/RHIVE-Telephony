package com.rhive.telephony.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalSize
import androidx.glance.action.ActionParameters
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import com.rhive.telephony.RhiveTelephonyApp
import com.rhive.telephony.data.PresenceToggleWorker
import com.rhive.telephony.data.WidgetStateSnapshot
import com.rhive.telephony.domain.PresenceMode

/**
 * Pixel Glance Widget #1: Honey Shield 1-Tap Presence Toggle (2x1 / 4x1).
 *
 * - Reads solely from Jetpack Preferences DataStore ([WidgetStateStore]) — zero bitmaps.
 * - Single tap cycles `ring_me` -> `honey_shield` ("On Roof") -> `dnd` -> `ring_me`,
 *   optimistically updates DataStore + refreshes Glance immediately, and enqueues
 *   [PresenceToggleWorker] to `PATCH /api/v2/me/presence`.
 * - Surfaces a live active-call indicator pill whenever a VoIP call is in progress.
 */
class HoneyShieldWidget : GlanceAppWidget() {

    override val sizeMode: SizeMode = SizeMode.Responsive(
        setOf(COMPACT_2X1, WIDE_4X1)
    )

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val store = RhiveTelephonyApp.from(context).container.widgetStateStore
        val snapshot = store.getSnapshot()

        provideContent {
            HoneyShieldWidgetContent(context = context, snapshot = snapshot)
        }
    }

    companion object {
        private val COMPACT_2X1 = DpSize(130.dp, 56.dp)
        private val WIDE_4X1 = DpSize(270.dp, 56.dp)
    }
}

@Composable
private fun HoneyShieldWidgetContent(
    context: Context,
    snapshot: WidgetStateSnapshot
) {
    val size = LocalSize.current
    val isWide = size.width >= 240.dp
    val mode = snapshot.presenceMode

    val badgeBg = when (mode) {
        PresenceMode.RING_ME -> GlanceRhiveColors.EmeraldContainer
        PresenceMode.HONEY_SHIELD -> GlanceRhiveColors.MagentaContainer
        PresenceMode.DND -> GlanceRhiveColors.AmberContainer
    }
    val accent = when (mode) {
        PresenceMode.RING_ME -> GlanceRhiveColors.Emerald
        PresenceMode.HONEY_SHIELD -> GlanceRhiveColors.Magenta
        PresenceMode.DND -> GlanceRhiveColors.Amber
    }

    Row(
        modifier = GlanceModifier
            .fillMaxSize()
            .cornerRadius(20.dp)
            .background(GlanceRhiveColors.Obsidian)
            .clickable(actionRunCallback<CyclePresenceActionCallback>())
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        // Presence Status Pill
        Box(
            modifier = GlanceModifier
                .cornerRadius(12.dp)
                .background(badgeBg)
                .padding(horizontal = 10.dp, vertical = 6.dp),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = mode.shortLabel,
                style = TextStyle(
                    color = accent,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold
                ),
                maxLines = 1
            )
        }

        Spacer(modifier = GlanceModifier.width(10.dp))

        Column(modifier = GlanceModifier.defaultWeight()) {
            if (snapshot.isInActiveCall) {
                Text(
                    text = "LIVE CALL · ${snapshot.activeCallSummary ?: "Active"}",
                    style = TextStyle(
                        color = GlanceRhiveColors.Emerald,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Bold
                    ),
                    maxLines = 1,
                    modifier = GlanceModifier.clickable(
                        actionStartActivity(GlanceDeepLinks.activeCallIntent(context))
                    )
                )
            } else {
                Text(
                    text = mode.displayLabel,
                    style = TextStyle(
                        color = GlanceRhiveColors.TextPrimary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold
                    ),
                    maxLines = 1
                )
            }

            if (isWide) {
                Spacer(modifier = GlanceModifier.height(2.dp))
                Text(
                    text = if (snapshot.isInActiveCall) {
                        "Tap LIVE CALL to return · Zero-Tax Audio"
                    } else {
                        mode.subtitle
                    },
                    style = TextStyle(
                        color = GlanceRhiveColors.TextSecondary,
                        fontSize = 11.sp
                    ),
                    maxLines = 1
                )
            }
        }

        if (isWide && !snapshot.isInActiveCall) {
            Spacer(modifier = GlanceModifier.width(8.dp))
            Box(
                modifier = GlanceModifier
                    .cornerRadius(10.dp)
                    .background(GlanceRhiveColors.SurfaceElevated)
                    .padding(horizontal = 8.dp, vertical = 5.dp),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = "CYCLE",
                    style = TextStyle(
                        color = GlanceRhiveColors.TextSecondary,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold
                    )
                )
            }
        }
    }
}

/**
 * 1-Tap Glance ActionCallback cycling `ring_me -> honey_shield -> dnd -> ring_me`:
 *  1) Optimistically updates DataStore
 *  2) Refreshes `HoneyShieldWidget` immediately (<50ms Pixel home-screen feedback)
 *  3) Enqueues `PresenceToggleWorker` -> `PATCH /api/v2/me/presence`
 */
class CyclePresenceActionCallback : ActionCallback {
    override suspend fun onAction(
        context: Context,
        glanceId: GlanceId,
        parameters: ActionParameters
    ) {
        val store = RhiveTelephonyApp.from(context).container.widgetStateStore
        val current = store.getSnapshot().presenceMode
        val next = current.next()

        store.updatePresenceOptimistic(next)
        HoneyShieldWidget().updateAll(context)
        PresenceToggleWorker.enqueue(context, targetMode = next, previousMode = current)
    }
}
