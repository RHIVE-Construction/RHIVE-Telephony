package com.rhive.telephony.telecom

import android.content.ComponentName
import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.telecom.PhoneAccount
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import com.rhive.telephony.R
import com.rhive.telephony.domain.ActiveCallUiState
import com.twilio.voice.CallInvite
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.util.concurrent.ConcurrentHashMap

/**
 * Process-wide registry bridging FCM `CallInvite` delivery -> Telecom `ConnectionService`
 * and exposing live active call state to Compose UI & Pixel Glance Widgets.
 */
object ActiveCallStateBus {
    private val pendingInvites = ConcurrentHashMap<String, CallInvite>()

    @Volatile
    var activeConnection: RhiveVoiceConnection? = null

    private val _activeCallState = MutableStateFlow<ActiveCallUiState?>(null)
    val activeCallState: StateFlow<ActiveCallUiState?> = _activeCallState.asStateFlow()

    fun storePendingInvite(callSid: String, invite: CallInvite) {
        pendingInvites[callSid] = invite
    }

    fun consumePendingInvite(callSid: String): CallInvite? = pendingInvites.remove(callSid)

    fun cancelPendingInvite(callSid: String) {
        pendingInvites.remove(callSid)
        val current = activeConnection
        if (current != null && current.callSid == callSid) {
            current.onRemoteCancelled()
        }
    }

    fun publishState(state: ActiveCallUiState?) {
        _activeCallState.value = state
    }

    fun updateState(transform: (ActiveCallUiState) -> ActiveCallUiState) {
        val current = _activeCallState.value ?: return
        _activeCallState.value = transform(current)
    }
}

/**
 * Registers RHIVE Sovereign Voice as a self-managed Android Telecom `PhoneAccount`
 * (`CAPABILITY_SELF_MANAGED`) so incoming calls ring natively on locked Pixel 8 Pro / Pixel 11 Pro
 * screens and integrate seamlessly with truck Bluetooth & Android Auto without violating
 * Android 14/15/16 background FGS startup restrictions.
 */
class TelecomAccountRegistrar(private val context: Context) {

    private val telecomManager: TelecomManager? =
        context.getSystemService(TelecomManager::class.java)

    val phoneAccountHandle: PhoneAccountHandle = PhoneAccountHandle(
        ComponentName(context, RhiveVoiceConnectionService::class.java),
        PHONE_ACCOUNT_ID
    )

    fun registerPhoneAccount() {
        val tm = telecomManager ?: return
        val account = PhoneAccount.builder(
            phoneAccountHandle,
            context.getString(R.string.phone_account_label)
        )
            .setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED)
            .addSupportedUriScheme(PhoneAccount.SCHEME_TEL)
            .build()

        runCatching { tm.registerPhoneAccount(account) }
    }

    /**
     * Triggers `TelecomManager.addNewIncomingCall()` from `RhiveFirebaseMessagingService` upon
     * receiving a high-priority Twilio `CallInvite` or RHIVE VoIP wakeup FCM payload.
     */
    fun reportIncomingCall(
        callSid: String,
        fromE164: String,
        toE164: String,
        callerName: String? = null,
        driveFolderUrl: String? = null
    ): Boolean {
        val tm = telecomManager ?: return false
        registerPhoneAccount()

        val extras = Bundle().apply {
            putString(EXTRA_CALL_SID, callSid)
            putString(EXTRA_FROM_E164, fromE164)
            putString(EXTRA_TO_E164, toE164)
            putString(EXTRA_CALLER_NAME, callerName ?: fromE164)
            putString(EXTRA_DRIVE_FOLDER_URL, driveFolderUrl)
            putParcelable(
                TelecomManager.EXTRA_INCOMING_CALL_ADDRESS,
                Uri.fromParts(PhoneAccount.SCHEME_TEL, fromE164, null)
            )
        }

        return runCatching {
            tm.addNewIncomingCall(phoneAccountHandle, extras)
            true
        }.getOrDefault(false)
    }

    /**
     * Initiates a self-managed outgoing VoIP call through `TelecomManager.placeCall()`.
     */
    fun placeOutgoingCall(
        toE164: String,
        fromDidE164: String,
        callerName: String? = null
    ): Boolean {
        val tm = telecomManager ?: return false
        registerPhoneAccount()

        val callExtras = Bundle().apply {
            putString(EXTRA_TO_E164, toE164)
            putString(EXTRA_FROM_E164, fromDidE164)
            putString(EXTRA_CALLER_NAME, callerName ?: toE164)
        }
        val placeExtras = Bundle().apply {
            putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, phoneAccountHandle)
            putBundle(TelecomManager.EXTRA_OUTGOING_CALL_EXTRAS, callExtras)
        }

        val uri = Uri.fromParts(PhoneAccount.SCHEME_TEL, toE164, null)
        return runCatching {
            @Suppress("MissingPermission")
            tm.placeCall(uri, placeExtras)
            true
        }.getOrDefault(false)
    }

    companion object {
        const val PHONE_ACCOUNT_ID = "rhive_sovereign_voip_account"
        const val EXTRA_CALL_SID = "rhive_extra_call_sid"
        const val EXTRA_FROM_E164 = "rhive_extra_from_e164"
        const val EXTRA_TO_E164 = "rhive_extra_to_e164"
        const val EXTRA_CALLER_NAME = "rhive_extra_caller_name"
        const val EXTRA_DRIVE_FOLDER_URL = "rhive_extra_drive_folder_url"
    }
}
