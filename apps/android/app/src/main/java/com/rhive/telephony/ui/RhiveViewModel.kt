package com.rhive.telephony.ui

import android.app.Application
import android.content.Context
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.rhive.telephony.RhiveTelephonyApp
import com.rhive.telephony.data.AuthState
import com.rhive.telephony.data.DismissDraftRequestDto
import com.rhive.telephony.data.GlanceWidgetRefresher
import com.rhive.telephony.data.HoneyOutboundRequestDto
import com.rhive.telephony.data.PresenceToggleWorker
import com.rhive.telephony.data.RhiveAuthException
import com.rhive.telephony.data.WidgetStateSnapshot
import com.rhive.telephony.domain.ActiveCallUiState
import com.rhive.telephony.domain.InboxItem
import com.rhive.telephony.domain.PhoneNumberUtils
import com.rhive.telephony.telecom.ActiveCallStateBus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

/**
 * Strictly 3 Elon-Minimalist App Tabs for Pixel 8 Pro / Pixel 11 Pro.
 */
enum class PixelAppTab(val label: String) {
    INBOX("Inbox"),
    DIALER("Dialer"),
    APPROVALS("Approvals")
}

data class RhiveMainUiState(
    val authState: AuthState = AuthState.Loading,
    val selectedTab: PixelAppTab = PixelAppTab.INBOX,
    val widgetState: WidgetStateSnapshot = WidgetStateSnapshot(),
    val activeCall: ActiveCallUiState? = null,
    val inboxItems: List<InboxItem> = emptyList(),
    val dialerDigits: String = "",
    val isSyncing: Boolean = false,
    val statusMessage: String? = null
)

class RhiveViewModel(application: Application) : AndroidViewModel(application) {

    private val app = RhiveTelephonyApp.from(application)
    private val container = app.container

    private val selectedTab = MutableStateFlow(PixelAppTab.INBOX)
    private val inboxItems = MutableStateFlow<List<InboxItem>>(emptyList())
    private val dialerDigits = MutableStateFlow("")
    private val isSyncing = MutableStateFlow(false)
    private val statusMessage = MutableStateFlow<String?>(null)

    val uiState: StateFlow<RhiveMainUiState> = combine(
        container.authRepository.authState,
        selectedTab,
        container.widgetStateStore.stateFlow,
        ActiveCallStateBus.activeCallState,
        inboxItems,
        dialerDigits,
        isSyncing,
        statusMessage
    ) { values ->
        @Suppress("UNCHECKED_CAST")
        RhiveMainUiState(
            authState = values[0] as AuthState,
            selectedTab = values[1] as PixelAppTab,
            widgetState = values[2] as WidgetStateSnapshot,
            activeCall = values[3] as ActiveCallUiState?,
            inboxItems = values[4] as List<InboxItem>,
            dialerDigits = values[5] as String,
            isSyncing = values[6] as Boolean,
            statusMessage = values[7] as String?
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5000),
        initialValue = RhiveMainUiState()
    )

    init {
        viewModelScope.launch {
            val state = container.authRepository.restoreSession()
            if (state is AuthState.Authenticated) {
                refreshAll()
            }
        }
    }

    fun selectTab(tab: PixelAppTab) {
        selectedTab.value = tab
    }

    fun updateDialerDigits(next: String) {
        dialerDigits.value = next.take(18)
    }

    fun appendDialerDigit(digit: String) {
        if (dialerDigits.value.length < 18) {
            dialerDigits.value += digit
        }
    }

    fun backspaceDialerDigit() {
        if (dialerDigits.value.isNotEmpty()) {
            dialerDigits.value = dialerDigits.value.dropLast(1)
        }
    }

    fun clearStatusMessage() {
        statusMessage.value = null
    }

    fun signInWithGoogle(activityContext: Context) {
        viewModelScope.launch {
            isSyncing.value = true
            val result = container.authRepository.signInWithGoogle(activityContext)
            isSyncing.value = false
            if (result is AuthState.Authenticated) {
                refreshAll()
            }
        }
    }

    fun signOut() {
        viewModelScope.launch {
            container.authRepository.signOut()
            GlanceWidgetRefresher.updateAllWidgets(app)
        }
    }

    fun refreshAll() {
        viewModelScope.launch(Dispatchers.IO) {
            isSyncing.value = true
            try {
                val profile = container.authRepository.refreshTokenAndProfile()
                if (profile != null) {
                    container.authRepository.registerCurrentDeviceFcm(profile.voiceToken)

                    val approvalsRes = runCatching {
                        container.authRepository.apiClient.api.getApprovals(status = "pending", limit = 25)
                    }.getOrNull()
                    if (approvalsRes != null) {
                        container.widgetStateStore.updatePendingApprovals(
                            approvalsRes.approvals.map { it.toDomain() }
                        )
                    }

                    val callsRes = runCatching {
                        container.authRepository.apiClient.api.getRecentCalls(limit = 30)
                    }.getOrNull()
                    if (callsRes != null) {
                        inboxItems.value = callsRes.calls.map { call ->
                            InboxItem(
                                id = call.callSid.ifBlank { call.id },
                                type = if (!call.transcript.isNullOrBlank()) "honey" else "call",
                                contactName = call.callerName.ifBlank { PhoneNumberUtils.formatDisplay(call.callerPhone) },
                                phoneE164 = PhoneNumberUtils.normalizeToE164(call.callerPhone) ?: call.callerPhone,
                                summary = call.summary.ifBlank { call.transcript?.take(140) ?: "VoIP Call" },
                                timestampLabel = call.createdAt.take(16).replace("T", " "),
                                direction = call.direction,
                                handledByHoney = !call.transcript.isNullOrBlank(),
                                driveFolderUrl = call.driveFolderUrl,
                                durationSec = call.duration
                            )
                        }
                    }

                    GlanceWidgetRefresher.updateAllWidgets(app)
                }
            } catch (authErr: RhiveAuthException) {
                statusMessage.value = authErr.message
            } catch (err: Exception) {
                statusMessage.value = "Sync failed: ${err.message}"
            } finally {
                isSyncing.value = false
            }
        }
    }

    fun cyclePresenceMode() {
        viewModelScope.launch(Dispatchers.IO) {
            val current = container.widgetStateStore.getSnapshot().presenceMode
            val next = current.next()
            container.widgetStateStore.updatePresenceOptimistic(next)
            GlanceWidgetRefresher.updateAllWidgets(app)
            PresenceToggleWorker.enqueue(app, targetMode = next, previousMode = current)
            statusMessage.value = "Presence -> ${next.displayLabel}"
        }
    }

    fun selectCallerId(e164: String) {
        viewModelScope.launch(Dispatchers.IO) {
            container.widgetStateStore.updateSelectedFromNumber(e164)
            statusMessage.value = "Outbound Caller ID set to ${PhoneNumberUtils.formatDisplay(e164)}"
        }
    }

    fun toggleFailoverCell(enabled: Boolean) {
        viewModelScope.launch(Dispatchers.IO) {
            container.widgetStateStore.updateFailoverCellEnabled(enabled)
            statusMessage.value = if (enabled) {
                "Weak-signal cellular SIM failover enabled"
            } else {
                "Cellular SIM failover paused"
            }
        }
    }

    fun placeVoipCall(rawPhone: String, callerName: String? = null) {
        val normalized = PhoneNumberUtils.normalizeToE164(rawPhone)
        if (normalized == null) {
            statusMessage.value = "Enter a valid phone number"
            return
        }
        viewModelScope.launch(Dispatchers.IO) {
            val snap = container.widgetStateStore.getSnapshot()
            val placed = container.telecomRegistrar.placeOutgoingCall(
                toE164 = normalized,
                fromDidE164 = snap.selectedFromNumber,
                callerName = callerName ?: PhoneNumberUtils.formatDisplay(normalized)
            )
            if (!placed) {
                statusMessage.value = "Unable to place VoIP call. Verify MANAGE_OWN_CALLS & voice token."
            }
        }
    }

    fun dispatchHoneyOutbound(rawPhone: String, homeownerName: String = "Homeowner", scenario: String = "roof_intake") {
        val normalized = PhoneNumberUtils.normalizeToE164(rawPhone)
        if (normalized == null) {
            statusMessage.value = "Enter a valid 10-digit or E.164 phone number for Honey AI"
            return
        }
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val snap = container.widgetStateStore.getSnapshot()
                val res = container.authRepository.apiClient.api.dispatchHoneyOutbound(
                    HoneyOutboundRequestDto(
                        to = normalized,
                        callerName = homeownerName.ifBlank { "Homeowner" },
                        scenario = scenario,
                        fromNumber = snap.selectedFromNumber
                    )
                )
                statusMessage.value = if (res.success) {
                    "Honey AI dispatched to ${PhoneNumberUtils.formatDisplay(normalized)}"
                } else {
                    res.message ?: "Honey dispatch failed"
                }
            } catch (authErr: RhiveAuthException) {
                statusMessage.value = authErr.message
            } catch (err: Exception) {
                statusMessage.value = "Honey dispatch error: ${err.message}"
            }
        }
    }

    fun approveDraft(approvalId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            container.widgetStateStore.removeApprovalOptimistic(approvalId)
            GlanceWidgetRefresher.updateAllWidgets(app)
            try {
                container.authRepository.apiClient.api.approveDraft(approvalId)
                statusMessage.value = "Approved & dispatched via RHIVE Carrier Router"
                refreshAll()
            } catch (authErr: RhiveAuthException) {
                statusMessage.value = authErr.message
                refreshAll()
            } catch (err: Exception) {
                statusMessage.value = "Approve failed: ${err.message}"
                refreshAll()
            }
        }
    }

    fun dismissDraft(approvalId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            container.widgetStateStore.removeApprovalOptimistic(approvalId)
            GlanceWidgetRefresher.updateAllWidgets(app)
            try {
                container.authRepository.apiClient.api.dismissDraft(
                    id = approvalId,
                    body = DismissDraftRequestDto(reason = "Dismissed from Pixel")
                )
                statusMessage.value = "Draft dismissed"
            } catch (err: Exception) {
                statusMessage.value = "Dismiss failed: ${err.message}"
                refreshAll()
            }
        }
    }

    fun handleDeepLink(action: String?, phone: String?) {
        when (action) {
            "dial" -> {
                if (!phone.isNullOrBlank()) {
                    dialerDigits.value = phone
                    selectedTab.value = PixelAppTab.DIALER
                    placeVoipCall(phone)
                } else {
                    selectedTab.value = PixelAppTab.DIALER
                }
            }

            "honey-dispatch" -> {
                selectedTab.value = PixelAppTab.DIALER
                if (!phone.isNullOrBlank()) {
                    dialerDigits.value = phone
                }
            }

            "approvals" -> {
                selectedTab.value = PixelAppTab.APPROVALS
                refreshAll()
            }

            "call" -> {
                // ActiveCallScreen automatically renders when ActiveCallStateBus has an active call
            }
        }
    }
}
