package com.rhive.telephony.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.material.icons.filled.BluetoothAudio
import androidx.compose.material.icons.filled.CallEnd
import androidx.compose.material.icons.filled.FolderOpen
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.MicOff
import androidx.compose.material.icons.filled.SmartToy
import androidx.compose.material.icons.filled.VolumeUp
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.rhive.telephony.domain.ActiveCallPhase
import com.rhive.telephony.domain.ActiveCallUiState
import com.rhive.telephony.domain.CallAudioRoute
import com.rhive.telephony.domain.CoPilotHint
import com.rhive.telephony.domain.PhoneNumberUtils
import com.rhive.telephony.ui.theme.RhiveColors
import kotlinx.coroutines.delay

/**
 * Native Dark Pixel Active Call Cockpit:
 *  - Caller ID & Live Timer
 *  - Google Drive Project Folder 1-tap button
 *  - Live Silent AI Co-Pilot Hints (`/ws/copilot` — $0.00/min Twilio stream fee)
 *  - 1-Tap `Hand to Honey AI` transfer
 *  - Mute / Speaker / Truck Bluetooth & Android Auto switcher + Zero-Tax Local Recording pulse
 */
@Composable
fun ActiveCallScreen(
    callState: ActiveCallUiState,
    onToggleMute: () -> Unit,
    onSelectRoute: (CallAudioRoute) -> Unit,
    onHandToHoney: () -> Unit,
    onHangUp: () -> Unit
) {
    val context = LocalContext.current
    var elapsedSec by remember(callState.callSid) { mutableLongStateOf(0L) }

    LaunchedEffect(callState.callSid, callState.phase) {
        while (callState.phase == ActiveCallPhase.ACTIVE || callState.phase == ActiveCallPhase.RECONNECTING) {
            elapsedSec = ((System.currentTimeMillis() - callState.startedAtEpochMs) / 1000L).coerceAtLeast(0L)
            delay(1000L)
        }
    }

    val mins = elapsedSec / 60
    val secs = elapsedSec % 60
    val timerText = "%02d:%02d".format(mins, secs)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(RhiveColors.Obsidian)
            .padding(horizontal = 20.dp, vertical = 20.dp),
        verticalArrangement = Arrangement.SpaceBetween
    ) {
        // Top Header: Caller Identity, Status & Zero-Tax Recording Pill
        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = if (callState.isLocalRecordingActive) RhiveColors.EmeraldContainer else RhiveColors.SurfaceElevated,
                    border = BorderStroke(
                        1.dp,
                        if (callState.isLocalRecordingActive) RhiveColors.Emerald else RhiveColors.BorderSubtle
                    )
                ) {
                    Text(
                        text = if (callState.isLocalRecordingActive) "REC \$0/MIN LOCAL" else callState.phase.name,
                        style = MaterialTheme.typography.labelSmall,
                        color = if (callState.isLocalRecordingActive) RhiveColors.Emerald else RhiveColors.TextSecondary,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                    )
                }

                if (callState.dossier?.discHint != null) {
                    Surface(
                        shape = RoundedCornerShape(999.dp),
                        color = RhiveColors.MagentaContainer
                    ) {
                        Text(
                            text = "DISC: ${callState.dossier.discHint}",
                            style = MaterialTheme.typography.labelSmall,
                            color = RhiveColors.Magenta,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(18.dp))

            Text(
                text = callState.dossier?.name ?: callState.callerName,
                fontSize = 28.sp,
                fontWeight = FontWeight.Bold,
                color = RhiveColors.TextPrimary
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = PhoneNumberUtils.formatDisplay(callState.remotePhoneE164),
                style = MaterialTheme.typography.titleMedium,
                fontFamily = FontFamily.Monospace,
                color = RhiveColors.TextSecondary
            )
            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = when (callState.phase) {
                    ActiveCallPhase.ACTIVE -> "$timerText · via ${PhoneNumberUtils.formatDisplay(callState.localDidE164)}"
                    ActiveCallPhase.DIALING_OUTBOUND -> "Dialing via RHIVE Twilio VoIP..."
                    ActiveCallPhase.RINGING_INCOMING -> "Incoming RHIVE Call..."
                    ActiveCallPhase.RECONNECTING -> "Weak roof signal — reconnecting..."
                    ActiveCallPhase.FAILOVER_CELL_BRIDGE -> "Cellular SIM Failover Armed"
                    else -> "Connecting..."
                },
                style = MaterialTheme.typography.labelSmall,
                color = RhiveColors.Emerald
            )

            if (!callState.lastStatusBanner.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(8.dp))
                Text(
                    text = callState.lastStatusBanner,
                    style = MaterialTheme.typography.labelSmall,
                    color = RhiveColors.Amber
                )
            }

            // Google Drive Project Folder Button
            val driveUrl = callState.dossier?.driveFolderUrl
            if (!driveUrl.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(12.dp))
                Surface(
                    modifier = Modifier.clickable {
                        runCatching {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(driveUrl)))
                        }
                    },
                    shape = RoundedCornerShape(12.dp),
                    color = RhiveColors.SurfaceElevated,
                    border = BorderStroke(1.dp, RhiveColors.Amber.copy(alpha = 0.7f))
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Default.FolderOpen,
                            contentDescription = "Open Drive Folder",
                            tint = RhiveColors.Amber,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(
                            text = "OPEN GOOGLE DRIVE PROJECT",
                            style = MaterialTheme.typography.labelSmall,
                            color = RhiveColors.TextPrimary
                        )
                    }
                }
            }
        }

        // Middle: Live Silent AI Co-Pilot Hints Stream
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
                .padding(vertical = 14.dp)
        ) {
            Text(
                text = "SILENT AI CO-PILOT HINTS",
                style = MaterialTheme.typography.labelSmall,
                color = RhiveColors.Magenta
            )
            Spacer(modifier = Modifier.height(8.dp))

            if (callState.copilotHints.isEmpty()) {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(14.dp),
                    colors = CardDefaults.cardColors(containerColor = RhiveColors.SurfaceDark),
                    border = BorderStroke(1.dp, RhiveColors.BorderSubtle)
                ) {
                    Text(
                        text = "Listening silently for roofing objections (Utah UPPA, slat board, Duration FLEX, pricing)...",
                        style = MaterialTheme.typography.bodyMedium,
                        color = RhiveColors.TextMuted,
                        modifier = Modifier.padding(14.dp)
                    )
                }
            } else {
                LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(callState.copilotHints, key = { it.id }) { hint ->
                        CoPilotHintCard(hint)
                    }
                }
            }
        }

        // Bottom Controls: 1-Tap Hand to Honey AI + Audio Controls + Hangup
        Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Button(
                onClick = onHandToHoney,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(50.dp),
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = RhiveColors.Magenta,
                    contentColor = Color.White
                )
            ) {
                Icon(Icons.Default.SmartToy, contentDescription = null, modifier = Modifier.size(20.dp))
                Spacer(modifier = Modifier.width(8.dp))
                Text("HAND TO HONEY AI", style = MaterialTheme.typography.labelLarge)
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceEvenly,
                verticalAlignment = Alignment.CenterVertically
            ) {
                CallControlCircle(
                    icon = if (callState.isMuted) Icons.Default.MicOff else Icons.Default.Mic,
                    label = if (callState.isMuted) "Muted" else "Mute",
                    active = callState.isMuted,
                    onClick = onToggleMute
                )
                CallControlCircle(
                    icon = Icons.Default.VolumeUp,
                    label = "Speaker",
                    active = callState.audioRoute == CallAudioRoute.SPEAKER,
                    onClick = {
                        val next = if (callState.audioRoute == CallAudioRoute.SPEAKER) {
                            CallAudioRoute.EARPIECE
                        } else {
                            CallAudioRoute.SPEAKER
                        }
                        onSelectRoute(next)
                    }
                )
                CallControlCircle(
                    icon = Icons.Default.BluetoothAudio,
                    label = "Bluetooth",
                    active = callState.audioRoute == CallAudioRoute.BLUETOOTH,
                    onClick = { onSelectRoute(CallAudioRoute.BLUETOOTH) }
                )
            }

            Box(
                modifier = Modifier.fillMaxWidth(),
                contentAlignment = Alignment.Center
            ) {
                Surface(
                    modifier = Modifier
                        .size(68.dp)
                        .clip(CircleShape)
                        .clickable(onClick = onHangUp),
                    color = RhiveColors.Crimson
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            imageVector = Icons.Default.CallEnd,
                            contentDescription = "Hang Up",
                            tint = Color.White,
                            modifier = Modifier.size(30.dp)
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun CoPilotHintCard(hint: CoPilotHint) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        colors = CardDefaults.cardColors(containerColor = RhiveColors.SurfaceElevated),
        border = BorderStroke(1.dp, RhiveColors.Magenta.copy(alpha = 0.5f))
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Text(
                text = "${hint.category.uppercase()} · ${hint.title}",
                style = MaterialTheme.typography.labelSmall,
                color = RhiveColors.Magenta
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = hint.guidance,
                style = MaterialTheme.typography.bodyMedium,
                color = RhiveColors.TextPrimary
            )
        }
    }
}

@Composable
private fun CallControlCircle(
    icon: ImageVector,
    label: String,
    active: Boolean,
    onClick: () -> Unit
) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Surface(
            modifier = Modifier
                .size(56.dp)
                .clip(CircleShape)
                .clickable(onClick = onClick),
            color = if (active) Color.White else RhiveColors.SurfaceElevated,
            border = BorderStroke(1.dp, if (active) Color.White else RhiveColors.BorderSubtle)
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    imageVector = icon,
                    contentDescription = label,
                    tint = if (active) RhiveColors.Obsidian else RhiveColors.TextPrimary,
                    modifier = Modifier.size(24.dp)
                )
            }
        }
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = RhiveColors.TextSecondary
        )
    }
}
