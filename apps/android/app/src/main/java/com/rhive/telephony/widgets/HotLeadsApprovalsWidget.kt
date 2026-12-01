package com.rhive.telephony.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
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
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import com.rhive.telephony.RhiveTelephonyApp
import com.rhive.telephony.data.ApproveDraftWorker
import com.rhive.telephony.data.WidgetStateSnapshot
import com.rhive.telephony.data.WidgetSyncWorker
import com.rhive.telephony.domain.ApprovalDraft

val APPROVAL_ID_PARAM_KEY = ActionParameters.Key<String>("approval_id")

/**
 * Pixel Glance Widget #2: Hot Leads & Guarded Autopilot Approvals (4x2).
 *
 * - Real-time FCM-synced (`WIDGET_SYNC` -> `WidgetSyncWorker` -> DataStore) list of top 3
 *   pending Guarded Autopilot drafts & hot leads.
 * - Provides 1-tap `Approve` ([ApproveDraftActionCallback]) and `Call` deep-link actions
 *   straight from the Pixel 8 Pro / Pixel 11 Pro home screen!
 */
class HotLeadsApprovalsWidget : GlanceAppWidget() {

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val store = RhiveTelephonyApp.from(context).container.widgetStateStore
        val snapshot = store.getSnapshot()

        provideContent {
            HotLeadsApprovalsWidgetContent(context = context, snapshot = snapshot)
        }
    }
}

@Composable
private fun HotLeadsApprovalsWidgetContent(
    context: Context,
    snapshot: WidgetStateSnapshot
) {
    val topThree = snapshot.pendingApprovals.take(3)

    Column(
        modifier = GlanceModifier
            .fillMaxSize()
            .cornerRadius(20.dp)
            .background(GlanceRhiveColors.Obsidian)
            .padding(12.dp)
    ) {
        // Header Row
        Row(
            modifier = GlanceModifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "HOT LEADS · APPROVALS (${snapshot.pendingApprovals.size})",
                style = TextStyle(
                    color = GlanceRhiveColors.Magenta,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold
                ),
                maxLines = 1,
                modifier = GlanceModifier
                    .defaultWeight()
                    .clickable(actionStartActivity(GlanceDeepLinks.approvalsIntent(context)))
            )

            Box(
                modifier = GlanceModifier
                    .cornerRadius(8.dp)
                    .background(GlanceRhiveColors.SurfaceElevated)
                    .clickable(actionRunCallback<RefreshApprovalsWidgetCallback>())
                    .padding(horizontal = 8.dp, vertical = 4.dp)
            ) {
                Text(
                    text = "SYNC",
                    style = TextStyle(
                        color = GlanceRhiveColors.TextSecondary,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold
                    )
                )
            }
        }

        Spacer(modifier = GlanceModifier.height(8.dp))

        if (topThree.isEmpty()) {
            Box(
                modifier = GlanceModifier
                    .fillMaxSize()
                    .cornerRadius(14.dp)
                    .background(GlanceRhiveColors.SurfaceDark)
                    .clickable(actionStartActivity(GlanceDeepLinks.approvalsIntent(context)))
                    .padding(12.dp),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = "Queue clear · Honey AI will push new hot leads here in real time",
                    style = TextStyle(
                        color = GlanceRhiveColors.TextSecondary,
                        fontSize = 12.sp
                    ),
                    maxLines = 2
                )
            }
        } else {
            topThree.forEachIndexed { idx, draft ->
                ApprovalWidgetRow(context = context, draft = draft)
                if (idx < topThree.lastIndex) {
                    Spacer(modifier = GlanceModifier.height(6.dp))
                }
            }
        }
    }
}

@Composable
private fun ApprovalWidgetRow(
    context: Context,
    draft: ApprovalDraft
) {
    Row(
        modifier = GlanceModifier
            .fillMaxWidth()
            .cornerRadius(12.dp)
            .background(GlanceRhiveColors.SurfaceElevated)
            .padding(horizontal = 10.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(
            modifier = GlanceModifier
                .defaultWeight()
                .clickable(actionStartActivity(GlanceDeepLinks.approvalsIntent(context)))
        ) {
            Text(
                text = draft.contactName,
                style = TextStyle(
                    color = GlanceRhiveColors.TextPrimary,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold
                ),
                maxLines = 1
            )
            Text(
                text = draft.draftBody,
                style = TextStyle(
                    color = GlanceRhiveColors.TextSecondary,
                    fontSize = 11.sp
                ),
                maxLines = 1
            )
        }

        Spacer(modifier = GlanceModifier.width(6.dp))

        // 1-Tap Approve Button
        Box(
            modifier = GlanceModifier
                .cornerRadius(9.dp)
                .background(GlanceRhiveColors.Emerald)
                .clickable(
                    actionRunCallback<ApproveDraftActionCallback>(
                        actionParametersOf(APPROVAL_ID_PARAM_KEY to draft.id)
                    )
                )
                .padding(horizontal = 9.dp, vertical = 6.dp),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = "Approve",
                style = TextStyle(
                    color = GlanceRhiveColors.Black,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold
                )
            )
        }

        Spacer(modifier = GlanceModifier.width(5.dp))

        // 1-Tap Call Button
        Box(
            modifier = GlanceModifier
                .cornerRadius(9.dp)
                .background(GlanceRhiveColors.MagentaContainer)
                .clickable(
                    actionStartActivity(GlanceDeepLinks.dialIntent(context, draft.phoneE164))
                )
                .padding(horizontal = 9.dp, vertical = 6.dp),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = "Call",
                style = TextStyle(
                    color = GlanceRhiveColors.Magenta,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold
                )
            )
        }
    }
}

/**
 * 1-Tap Home Screen Approval callback:
 * Optimistically removes draft from DataStore, refreshes Widget #2, and enqueues
 * [ApproveDraftWorker] to execute `POST /api/v2/approvals/{id}/approve`.
 */
class ApproveDraftActionCallback : ActionCallback {
    override suspend fun onAction(
        context: Context,
        glanceId: GlanceId,
        parameters: ActionParameters
    ) {
        val approvalId = parameters[APPROVAL_ID_PARAM_KEY]?.takeIf { it.isNotBlank() } ?: return
        val store = RhiveTelephonyApp.from(context).container.widgetStateStore
        store.removeApprovalOptimistic(approvalId)
        HotLeadsApprovalsWidget().updateAll(context)
        ApproveDraftWorker.enqueue(context, approvalId)
    }
}

class RefreshApprovalsWidgetCallback : ActionCallback {
    override suspend fun onAction(
        context: Context,
        glanceId: GlanceId,
        parameters: ActionParameters
    ) {
        WidgetSyncWorker.enqueueImmediate(context, reason = "widget_manual_sync")
    }
}
