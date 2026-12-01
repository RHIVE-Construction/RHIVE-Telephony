package com.rhive.telephony.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.SmartToy
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.rhive.telephony.domain.InboxItem
import com.rhive.telephony.domain.PhoneNumberUtils
import com.rhive.telephony.domain.PresenceMode
import com.rhive.telephony.ui.theme.RhiveColors

/**
 * Tab 1: Unified Calls + SMS + Honey AI Transcripts Inbox with 1-tap `On Roof / Honey Shield` pill.
 */
@Composable
fun CallsInboxScreen(
    presenceMode: PresenceMode,
    inboxItems: List<InboxItem>,
    pendingApprovalsCount: Int,
    isSyncing: Boolean,
    onCyclePresence: () -> Unit,
    onRefresh: () -> Unit,
    onTapCall: (String, String) -> Unit,
    onOpenApprovals: () -> Unit
) {
    val context = LocalContext.current

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(RhiveColors.Obsidian)
            .padding(horizontal = 16.dp)
    ) {
        Spacer(modifier = Modifier.height(12.dp))

        // Top Bar: RHIVE Sovereign Header + Refresh
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Column {
                Text(
                    text = "RHIVE INBOX",
                    style = MaterialTheme.typography.labelSmall,
                    color = RhiveColors.Magenta
                )
                Text(
                    text = "Calls · SMS · Honey AI",
                    style = MaterialTheme.typography.headlineMedium,
                    color = RhiveColors.TextPrimary
                )
            }
            IconButton(onClick = onRefresh, enabled = !isSyncing) {
                Icon(
                    imageVector = Icons.Default.Refresh,
                    contentDescription = "Refresh Inbox",
                    tint = if (isSyncing) RhiveColors.Magenta else RhiveColors.TextSecondary
                )
            }
        }

        Spacer(modifier = Modifier.height(12.dp))

        // 1-Tap On Roof / Honey Shield Presence Pill
        PresenceCyclePill(
            presenceMode = presenceMode,
            onClick = onCyclePresence
        )

        if (pendingApprovalsCount > 0) {
            Spacer(modifier = Modifier.height(10.dp))
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onOpenApprovals() },
                shape = RoundedCornerShape(14.dp),
                color = RhiveColors.MagentaContainer,
                border = BorderStroke(1.dp, RhiveColors.Magenta.copy(alpha = 0.6f))
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = "$pendingApprovalsCount Guarded Autopilot draft(s) awaiting 1-tap approval",
                        style = MaterialTheme.typography.labelLarge,
                        color = Color.White,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = "REVIEW ->",
                        style = MaterialTheme.typography.labelSmall,
                        color = RhiveColors.Magenta
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(14.dp))

        if (inboxItems.isEmpty()) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(bottom = 48.dp),
                contentAlignment = Alignment.Center
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(
                        imageVector = Icons.Default.SmartToy,
                        contentDescription = null,
                        tint = RhiveColors.TextMuted,
                        modifier = Modifier.size(40.dp)
                    )
                    Spacer(modifier = Modifier.height(10.dp))
                    Text(
                        text = "All clear — Honey AI is guarding your lines",
                        style = MaterialTheme.typography.titleMedium,
                        color = RhiveColors.TextSecondary
                    )
                    Text(
                        text = "Pull refresh or dial out from the Dialer tab",
                        style = MaterialTheme.typography.bodyMedium,
                        color = RhiveColors.TextMuted
                    )
                }
            }
        } else {
            LazyColumn(
                contentPadding = PaddingValues(bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                items(inboxItems, key = { it.id }) { item ->
                    InboxItemCard(
                        item = item,
                        onCall = { onTapCall(item.phoneE164, item.contactName) },
                        onOpenDrive = { url ->
                            runCatching {
                                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                            }
                        }
                    )
                }
            }
        }
    }
}

@Composable
fun PresenceCyclePill(
    presenceMode: PresenceMode,
    onClick: () -> Unit
) {
    val accent = when (presenceMode) {
        PresenceMode.RING_ME -> RhiveColors.Emerald
        PresenceMode.HONEY_SHIELD -> RhiveColors.Magenta
        PresenceMode.DND -> RhiveColors.Amber
    }

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(16.dp),
        color = RhiveColors.SurfaceElevated,
        border = BorderStroke(1.5.dp, accent)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .background(accent.copy(alpha = 0.18f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Default.Shield,
                    contentDescription = "Presence Mode",
                    tint = accent,
                    modifier = Modifier.size(20.dp)
                )
            }
            Spacer(modifier = Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = presenceMode.displayLabel,
                    style = MaterialTheme.typography.titleMedium,
                    color = RhiveColors.TextPrimary
                )
                Text(
                    text = presenceMode.subtitle,
                    style = MaterialTheme.typography.bodyMedium,
                    color = RhiveColors.TextSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Spacer(modifier = Modifier.width(8.dp))
            Surface(
                shape = RoundedCornerShape(8.dp),
                color = accent.copy(alpha = 0.2f)
            ) {
                Text(
                    text = "TAP",
                    style = MaterialTheme.typography.labelSmall,
                    color = accent,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                )
            }
        }
    }
}

@Composable
private fun InboxItemCard(
    item: InboxItem,
    onCall: () -> Unit,
    onOpenDrive: (String) -> Unit
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = RhiveColors.SurfaceDark),
        border = BorderStroke(1.dp, RhiveColors.BorderSubtle)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = item.contactName,
                        style = MaterialTheme.typography.titleMedium,
                        color = RhiveColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    if (item.handledByHoney) {
                        Spacer(modifier = Modifier.width(8.dp))
                        Surface(
                            shape = RoundedCornerShape(6.dp),
                            color = RhiveColors.MagentaContainer
                        ) {
                            Text(
                                text = "HONEY AI",
                                style = MaterialTheme.typography.labelSmall,
                                color = RhiveColors.Magenta,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                            )
                        }
                    }
                }
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = "${PhoneNumberUtils.formatDisplay(item.phoneE164)} · ${item.timestampLabel}",
                    style = MaterialTheme.typography.labelSmall,
                    color = RhiveColors.TextMuted
                )
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = item.summary,
                    style = MaterialTheme.typography.bodyMedium,
                    color = RhiveColors.TextSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }

            Spacer(modifier = Modifier.width(10.dp))

            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Surface(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(CircleShape)
                        .clickable(onClick = onCall),
                    color = RhiveColors.EmeraldContainer,
                    border = BorderStroke(1.dp, RhiveColors.Emerald)
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            imageVector = Icons.Default.Call,
                            contentDescription = "Call ${item.contactName}",
                            tint = RhiveColors.Emerald,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                }

                if (!item.driveFolderUrl.isNullOrBlank()) {
                    IconButton(
                        onClick = { onOpenDrive(item.driveFolderUrl) },
                        modifier = Modifier.size(32.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.FolderOpen,
                            contentDescription = "Open Drive Project",
                            tint = RhiveColors.Amber,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            }
        }
    }
}
