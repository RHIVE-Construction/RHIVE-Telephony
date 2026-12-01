package com.rhive.telephony.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.rhive.telephony.data.WidgetStateSnapshot
import com.rhive.telephony.domain.ApprovalDraft
import com.rhive.telephony.domain.PhoneNumberUtils
import com.rhive.telephony.ui.theme.RhiveColors

/**
 * Tab 3: Guarded Autopilot 1-Tap Approvals Queue + Failover Cell SIM Toggle +
 * FCM Device Status + 3-Tier RBAC Badge.
 */
@Composable
fun ApprovalsSettingsScreen(
    widgetState: WidgetStateSnapshot,
    onApprove: (String) -> Unit,
    onDismiss: (String) -> Unit,
    onToggleFailover: (Boolean) -> Unit,
    onSignOut: () -> Unit
) {
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(RhiveColors.Obsidian)
            .padding(horizontal = 16.dp),
        contentPadding = PaddingValues(vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column {
                    Text(
                        text = "GUARDED AUTOPILOT",
                        style = MaterialTheme.typography.labelSmall,
                        color = RhiveColors.Magenta
                    )
                    Text(
                        text = "Approvals & Pixel Shield",
                        style = MaterialTheme.typography.headlineMedium,
                        color = RhiveColors.TextPrimary
                    )
                }

                // 3-Tier RBAC Role Badge
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = RhiveColors.MagentaContainer,
                    border = BorderStroke(1.dp, RhiveColors.Magenta)
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Default.VerifiedUser,
                            contentDescription = null,
                            tint = RhiveColors.Magenta,
                            modifier = Modifier.size(14.dp)
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = widgetState.userRole.badgeLabel,
                            style = MaterialTheme.typography.labelSmall,
                            color = Color.White
                        )
                    }
                }
            }
        }

        // Section 1: Pending Guarded Autopilot 1-Tap Approval Cards
        if (widgetState.pendingApprovals.isEmpty()) {
            item {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = RhiveColors.SurfaceDark),
                    border = BorderStroke(1.dp, RhiveColors.BorderSubtle)
                ) {
                    Column(modifier = Modifier.padding(16.dp)) {
                        Text(
                            text = "No pending drafts",
                            style = MaterialTheme.typography.titleMedium,
                            color = RhiveColors.TextPrimary
                        )
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            text = "Post-call AI follow-ups & hot lead replies appear here and on Pixel Widget #2 instantly via FCM.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = RhiveColors.TextSecondary
                        )
                    }
                }
            }
        } else {
            items(widgetState.pendingApprovals, key = { it.id }) { draft ->
                ApprovalDraftCard(
                    draft = draft,
                    onApprove = { onApprove(draft.id) },
                    onDismiss = { onDismiss(draft.id) }
                )
            }
        }

        // Section 2: Pixel Hardware, Cellular SIM Failover & Zero-Tax Status
        item {
            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = "PIXEL TELEPHONY & ZERO-TAX SETTINGS",
                style = MaterialTheme.typography.labelSmall,
                color = RhiveColors.TextMuted
            )
            Spacer(modifier = Modifier.height(8.dp))

            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(16.dp),
                colors = CardDefaults.cardColors(containerColor = RhiveColors.SurfaceDark),
                border = BorderStroke(1.dp, RhiveColors.BorderSubtle)
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp)
                ) {
                    // Failover Cell SIM Toggle
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Weak-Signal Cellular SIM Failover",
                                style = MaterialTheme.typography.titleMedium,
                                color = RhiveColors.TextPrimary
                            )
                            Text(
                                text = widgetState.failoverCellE164?.let {
                                    "Failover target: ${PhoneNumberUtils.formatDisplay(it)} (DND-safe)"
                                } ?: "Configure failover cell in RHIVE Admin",
                                style = MaterialTheme.typography.bodyMedium,
                                color = RhiveColors.TextSecondary
                            )
                        }
                        Switch(
                            checked = widgetState.failoverCellEnabled,
                            onCheckedChange = onToggleFailover,
                            colors = SwitchDefaults.colors(
                                checkedThumbColor = Color.White,
                                checkedTrackColor = RhiveColors.Emerald
                            )
                        )
                    }

                    // Device FCM & Zero-Tax Status Row
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column {
                            Text(
                                text = "FCM VoIP & Widget Sync",
                                style = MaterialTheme.typography.titleMedium,
                                color = RhiveColors.TextPrimary
                            )
                            Text(
                                text = if (widgetState.fcmRegistered) {
                                    "Registered · Pixel TelecomManager Armed"
                                } else {
                                    "Pending FCM registration (check google-services.json)"
                                },
                                style = MaterialTheme.typography.bodyMedium,
                                color = if (widgetState.fcmRegistered) RhiveColors.Emerald else RhiveColors.Amber
                            )
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column {
                            Text(
                                text = "Zero-Tax Client Recording",
                                style = MaterialTheme.typography.titleMedium,
                                color = RhiveColors.TextPrimary
                            )
                            Text(
                                text = "\$0.00/min Twilio Fee · Local WAV -> Google Drive",
                                style = MaterialTheme.typography.bodyMedium,
                                color = RhiveColors.Emerald
                            )
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = widgetState.userDisplayName.ifBlank { "RHIVE Operator" },
                                style = MaterialTheme.typography.titleMedium,
                                color = RhiveColors.TextPrimary
                            )
                            Text(
                                text = widgetState.userEmail,
                                style = MaterialTheme.typography.labelSmall,
                                color = RhiveColors.TextMuted
                            )
                        }
                        OutlinedButton(
                            onClick = onSignOut,
                            border = BorderStroke(1.dp, RhiveColors.BorderSubtle),
                            shape = RoundedCornerShape(10.dp)
                        ) {
                            Text("Sign Out", color = RhiveColors.TextSecondary)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ApprovalDraftCard(
    draft: ApprovalDraft,
    onApprove: () -> Unit,
    onDismiss: () -> Unit
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = RhiveColors.SurfaceElevated),
        border = BorderStroke(1.dp, RhiveColors.Magenta.copy(alpha = 0.45f))
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = draft.contactName,
                        style = MaterialTheme.typography.titleMedium,
                        color = RhiveColors.TextPrimary
                    )
                    Text(
                        text = PhoneNumberUtils.formatDisplay(draft.phoneE164),
                        style = MaterialTheme.typography.labelSmall,
                        color = RhiveColors.TextMuted
                    )
                }
                Surface(
                    shape = RoundedCornerShape(6.dp),
                    color = RhiveColors.MagentaContainer
                ) {
                    Text(
                        text = draft.actionType.uppercase(),
                        style = MaterialTheme.typography.labelSmall,
                        color = RhiveColors.Magenta,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                    )
                }
            }

            Spacer(modifier = Modifier.height(8.dp))

            Text(
                text = draft.draftBody,
                style = MaterialTheme.typography.bodyMedium,
                color = RhiveColors.TextPrimary
            )

            if (draft.rationale.isNotBlank()) {
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = "AI Note: ${draft.rationale}",
                    style = MaterialTheme.typography.labelSmall,
                    color = RhiveColors.TextSecondary
                )
            }

            Spacer(modifier = Modifier.height(12.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Button(
                    onClick = onApprove,
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = RhiveColors.Emerald,
                        contentColor = RhiveColors.Obsidian
                    )
                ) {
                    Icon(Icons.Default.Check, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("APPROVE & SEND", style = MaterialTheme.typography.labelLarge)
                }

                OutlinedButton(
                    onClick = onDismiss,
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, RhiveColors.BorderSubtle)
                ) {
                    Icon(Icons.Default.Close, contentDescription = "Dismiss", tint = RhiveColors.TextSecondary)
                }
            }
        }
    }
}
