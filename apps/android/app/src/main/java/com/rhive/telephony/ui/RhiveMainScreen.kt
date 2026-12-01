package com.rhive.telephony.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Dialpad
import androidx.compose.material.icons.filled.Inbox
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.TaskAlt
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.rhive.telephony.data.AuthState
import com.rhive.telephony.telecom.ActiveCallStateBus
import com.rhive.telephony.ui.theme.RhiveColors

/**
 * Root Compose container enforcing:
 *  - Fail-closed Firebase Google Sign-In Gate
 *  - Automatic Active Call Screen takeover during VoIP calls
 *  - Strictly 3 Elon-Minimalist Bottom Navigation Tabs: Inbox, Dialer, Approvals
 */
@Composable
fun RhiveMainScreen(
    state: RhiveMainUiState,
    viewModel: RhiveViewModel
) {
    val context = LocalContext.current
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(state.statusMessage) {
        val msg = state.statusMessage ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(msg)
        viewModel.clearStatusMessage()
    }

    // Full-screen Active Call Cockpit whenever a VoIP call is in progress
    if (state.activeCall != null) {
        val connection = ActiveCallStateBus.activeConnection
        ActiveCallScreen(
            callState = state.activeCall,
            onToggleMute = { connection?.toggleMute() },
            onSelectRoute = { route -> connection?.setRoute(route) },
            onHandToHoney = { connection?.handOffToHoneyAi() },
            onHangUp = { connection?.onDisconnect() }
        )
        return
    }

    when (val auth = state.authState) {
        is AuthState.Loading -> {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(RhiveColors.Obsidian),
                contentAlignment = Alignment.Center
            ) {
                CircularProgressIndicator(color = RhiveColors.Magenta)
            }
        }

        is AuthState.SignedOut, is AuthState.AccessDenied -> {
            SignInGateScreen(
                deniedReason = (auth as? AuthState.AccessDenied)?.reason,
                isLoading = state.isSyncing,
                onGoogleSignIn = { viewModel.signInWithGoogle(context) }
            )
        }

        is AuthState.Authenticated -> {
            Scaffold(
                containerColor = RhiveColors.Obsidian,
                snackbarHost = { SnackbarHost(snackbarHostState) },
                bottomBar = {
                    NavigationBar(
                        containerColor = RhiveColors.SurfaceDark,
                        tonalElevation = 0.dp
                    ) {
                        NavigationBarItem(
                            selected = state.selectedTab == PixelAppTab.INBOX,
                            onClick = { viewModel.selectTab(PixelAppTab.INBOX) },
                            icon = { Icon(Icons.Default.Inbox, contentDescription = "Inbox") },
                            label = { Text("Inbox") },
                            colors = rhiveNavItemColors()
                        )
                        NavigationBarItem(
                            selected = state.selectedTab == PixelAppTab.DIALER,
                            onClick = { viewModel.selectTab(PixelAppTab.DIALER) },
                            icon = { Icon(Icons.Default.Dialpad, contentDescription = "Dialer") },
                            label = { Text("Dialer") },
                            colors = rhiveNavItemColors()
                        )
                        NavigationBarItem(
                            selected = state.selectedTab == PixelAppTab.APPROVALS,
                            onClick = { viewModel.selectTab(PixelAppTab.APPROVALS) },
                            icon = { Icon(Icons.Default.TaskAlt, contentDescription = "Approvals") },
                            label = { Text("Approvals") },
                            colors = rhiveNavItemColors()
                        )
                    }
                }
            ) { innerPadding ->
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(innerPadding)
                ) {
                    when (state.selectedTab) {
                        PixelAppTab.INBOX -> CallsInboxScreen(
                            presenceMode = state.widgetState.presenceMode,
                            inboxItems = state.inboxItems,
                            pendingApprovalsCount = state.widgetState.pendingApprovals.size,
                            isSyncing = state.isSyncing,
                            onCyclePresence = viewModel::cyclePresenceMode,
                            onRefresh = viewModel::refreshAll,
                            onTapCall = { phone, name -> viewModel.placeVoipCall(phone, name) },
                            onOpenApprovals = { viewModel.selectTab(PixelAppTab.APPROVALS) }
                        )

                        PixelAppTab.DIALER -> DialerHoneyScreen(
                            digits = state.dialerDigits,
                            assignedNumbers = state.widgetState.assignedNumbers,
                            selectedFromNumber = state.widgetState.selectedFromNumber,
                            onDigitClick = viewModel::appendDialerDigit,
                            onBackspace = viewModel::backspaceDialerDigit,
                            onSelectFromNumber = viewModel::selectCallerId,
                            onPlaceCall = { phone -> viewModel.placeVoipCall(phone) },
                            onDispatchHoney = { phone, name -> viewModel.dispatchHoneyOutbound(phone, name) }
                        )

                        PixelAppTab.APPROVALS -> ApprovalsSettingsScreen(
                            widgetState = state.widgetState,
                            onApprove = viewModel::approveDraft,
                            onDismiss = viewModel::dismissDraft,
                            onToggleFailover = viewModel::toggleFailoverCell,
                            onSignOut = viewModel::signOut
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun rhiveNavItemColors() = NavigationBarItemDefaults.colors(
    selectedIconColor = RhiveColors.Magenta,
    selectedTextColor = RhiveColors.Magenta,
    indicatorColor = RhiveColors.MagentaContainer,
    unselectedIconColor = RhiveColors.TextMuted,
    unselectedTextColor = RhiveColors.TextMuted
)

@Composable
private fun SignInGateScreen(
    deniedReason: String?,
    isLoading: Boolean,
    onGoogleSignIn: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(RhiveColors.Obsidian)
            .padding(28.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Icon(
            imageVector = Icons.Default.Shield,
            contentDescription = "RHIVE Shield",
            tint = RhiveColors.Magenta,
            modifier = Modifier.size(64.dp)
        )
        Spacer(modifier = Modifier.height(16.dp))
        Text(
            text = "RHIVE SOVEREIGN PHONE",
            style = MaterialTheme.typography.headlineMedium,
            color = RhiveColors.TextPrimary,
            textAlign = TextAlign.Center
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = "Native Pixel 8 Pro / 11 Pro VoIP + Honey AI Shield\nSign in with @rhiveconstruction.com or Admin-invited email",
            style = MaterialTheme.typography.bodyMedium,
            color = RhiveColors.TextSecondary,
            textAlign = TextAlign.Center
        )

        if (!deniedReason.isNullOrBlank()) {
            Spacer(modifier = Modifier.height(16.dp))
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = RhiveColors.Crimson.copy(alpha = 0.15f),
                border = BorderStroke(1.dp, RhiveColors.Crimson)
            ) {
                Text(
                    text = deniedReason,
                    style = MaterialTheme.typography.bodyMedium,
                    color = Color(0xFFFCA5A5),
                    modifier = Modifier.padding(12.dp),
                    textAlign = TextAlign.Center
                )
            }
        }

        Spacer(modifier = Modifier.height(28.dp))

        Button(
            onClick = onGoogleSignIn,
            enabled = !isLoading,
            modifier = Modifier
                .fillMaxWidth()
                .height(54.dp),
            shape = RoundedCornerShape(14.dp),
            colors = ButtonDefaults.buttonColors(
                containerColor = RhiveColors.Magenta,
                contentColor = Color.White
            )
        ) {
            if (isLoading) {
                CircularProgressIndicator(
                    color = Color.White,
                    strokeWidth = 2.dp,
                    modifier = Modifier.size(20.dp)
                )
            } else {
                Text("SIGN IN WITH GOOGLE", style = MaterialTheme.typography.labelLarge)
            }
        }
    }
}
