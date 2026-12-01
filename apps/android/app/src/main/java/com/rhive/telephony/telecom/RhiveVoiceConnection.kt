package com.rhive.telephony.telecom

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.telecom.CallAudioState
import android.telecom.CallEndpoint
import android.telecom.Connection
import android.telecom.DisconnectCause
import android.telecom.TelecomManager
import android.util.Log
import androidx.annotation.RequiresApi
import com.rhive.telephony.RhiveTelephonyApp
import com.rhive.telephony.data.GlanceWidgetRefresher
import com.rhive.telephony.domain.ActiveCallPhase
import com.rhive.telephony.domain.ActiveCallUiState
import com.rhive.telephony.domain.CallAudioRoute
import com.rhive.telephony.domain.PhoneNumberUtils
import com.rhive.telephony.domain.PresenceMode
import com.rhive.telephony.ui.IncomingCallActivity
import com.twilio.voice.AcceptOptions
import com.twilio.voice.Call
import com.twilio.voice.CallException
import com.twilio.voice.CallInvite
import com.twilio.voice.ConnectOptions
import com.twilio.voice.Voice
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Self-managed Android Telecom `Connection` (`PROPERTY_SELF_MANAGED`) binding Twilio Voice Android SDK
 * with Pixel 8 Pro / Pixel 11 Pro audio routing (Bluetooth SCO, Android Auto, Speaker, Earpiece),
 * weak-signal cellular SIM failover, live `/ws/copilot` hints, and `$0.00/min` Zero-Tax local recording.
 */
class RhiveVoiceConnection(
    private val context: Context,
    val callSid: String,
    val remotePhoneE164: String,
    val localDidE164: String,
    val callerName: String,
    val isIncoming: Boolean,
    private val incomingInvite: CallInvite? = null,
    private val driveFolderUrl: String? = null,
    private val onConnectionEnded: (RhiveVoiceConnection) -> Unit
) : Connection() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val container = RhiveTelephonyApp.from(context).container
    private val audioManager = context.getSystemService(AudioManager::class.java)
    private val localRecorder = ZeroTaxLocalAudioRecorder(
        context = context,
        apiClient = container.authRepository.apiClient,
        scope = container.appScope
    )

    private var twilioCall: Call? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private var availableEndpoints: List<Any> = emptyList()
    private var qualityWarningCount = 0

    init {
        connectionProperties = PROPERTY_SELF_MANAGED
        connectionCapabilities = CAPABILITY_MUTE or CAPABILITY_HOLD or CAPABILITY_SUPPORT_HOLD
        audioModeIsVoip = true
        setCallerDisplayName(callerName, TelecomManager.PRESENTATION_ALLOWED)
        setAddress(
            Uri.fromParts("tel", remotePhoneE164, null),
            TelecomManager.PRESENTATION_ALLOWED
        )

        ActiveCallStateBus.activeConnection = this
        ActiveCallStateBus.publishState(
            ActiveCallUiState(
                callSid = callSid,
                remotePhoneE164 = remotePhoneE164,
                callerName = callerName,
                localDidE164 = localDidE164,
                phase = if (isIncoming) ActiveCallPhase.RINGING_INCOMING else ActiveCallPhase.DIALING_OUTBOUND,
                startedAtEpochMs = System.currentTimeMillis()
            )
        )
    }

    override fun onShowIncomingCallUi() {
        super.onShowIncomingCallUi()
        val intent = Intent(context, IncomingCallActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(TelecomAccountRegistrar.EXTRA_CALL_SID, callSid)
            putExtra(TelecomAccountRegistrar.EXTRA_FROM_E164, remotePhoneE164)
            putExtra(TelecomAccountRegistrar.EXTRA_CALLER_NAME, callerName)
            putExtra(TelecomAccountRegistrar.EXTRA_DRIVE_FOLDER_URL, driveFolderUrl)
        }
        runCatching { context.startActivity(intent) }
    }

    override fun onAnswer() {
        super.onAnswer()
        acquireVoipAudioFocus()
        ActiveCallStateBus.updateState { it.copy(phase = ActiveCallPhase.CONNECTING) }

        val invite = incomingInvite ?: ActiveCallStateBus.consumePendingInvite(callSid)
        if (invite != null) {
            val acceptOptions = AcceptOptions.Builder()
                .enableDscp(true)
                .build()
            twilioCall = invite.accept(context, acceptOptions, twilioCallListener)
        } else {
            // Fallback when answered via sovereign push before Twilio CallInvite arrived
            setActive()
            onCallConnectedInternal(callSid)
        }
    }

    override fun onReject() {
        super.onReject()
        incomingInvite?.reject(context)
        teardown(DisconnectCause(DisconnectCause.REJECTED))
    }

    fun startOutgoingTwilioCall(voiceAccessToken: String) {
        acquireVoipAudioFocus()
        setDialing()
        ActiveCallStateBus.updateState { it.copy(phase = ActiveCallPhase.DIALING_OUTBOUND) }

        val params = mapOf(
            "To" to remotePhoneE164,
            "From" to localDidE164
        )
        val connectOptions = ConnectOptions.Builder(voiceAccessToken)
            .params(params)
            .enableDscp(true)
            .build()

        twilioCall = Voice.connect(context, connectOptions, twilioCallListener)
    }

    override fun onDisconnect() {
        super.onDisconnect()
        twilioCall?.disconnect()
        teardown(DisconnectCause(DisconnectCause.LOCAL))
    }

    override fun onAbort() {
        super.onAbort()
        twilioCall?.disconnect()
        teardown(DisconnectCause(DisconnectCause.CANCELED))
    }

    override fun onHold() {
        super.onHold()
        twilioCall?.hold(true)
        setOnHold()
        ActiveCallStateBus.updateState { it.copy(isOnHold = true) }
    }

    override fun onUnhold() {
        super.onUnhold()
        twilioCall?.hold(false)
        setActive()
        ActiveCallStateBus.updateState { it.copy(isOnHold = false) }
    }

    @Deprecated("Deprecated in Android 14 in favor of onCallEndpointChanged; kept for API 28-33 compatibility")
    override fun onCallAudioStateChanged(state: CallAudioState?) {
        @Suppress("DEPRECATION")
        super.onCallAudioStateChanged(state)
        if (state == null) return
        val route = when (state.route) {
            CallAudioState.ROUTE_SPEAKER -> CallAudioRoute.SPEAKER
            CallAudioState.ROUTE_BLUETOOTH -> CallAudioRoute.BLUETOOTH
            else -> CallAudioRoute.EARPIECE
        }
        val btAvailable = (state.supportedRouteMask and CallAudioState.ROUTE_BLUETOOTH) != 0
        ActiveCallStateBus.updateState {
            it.copy(
                isMuted = state.isMuted,
                audioRoute = route,
                isBluetoothAvailable = btAvailable
            )
        }
    }

    @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
    override fun onAvailableCallEndpointsChanged(availableEndpoints: List<CallEndpoint>) {
        super.onAvailableCallEndpointsChanged(availableEndpoints)
        this.availableEndpoints = availableEndpoints.toList()
        val btAvailable = availableEndpoints.any { it.endpointType == CallEndpoint.TYPE_BLUETOOTH }
        ActiveCallStateBus.updateState { it.copy(isBluetoothAvailable = btAvailable) }
    }

    @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
    override fun onCallEndpointChanged(callEndpoint: CallEndpoint) {
        super.onCallEndpointChanged(callEndpoint)
        val route = when (callEndpoint.endpointType) {
            CallEndpoint.TYPE_SPEAKER -> CallAudioRoute.SPEAKER
            CallEndpoint.TYPE_BLUETOOTH -> CallAudioRoute.BLUETOOTH
            else -> CallAudioRoute.EARPIECE
        }
        ActiveCallStateBus.updateState { it.copy(audioRoute = route) }
    }

    fun toggleMute(): Boolean {
        val currentMuted = ActiveCallStateBus.activeCallState.value?.isMuted ?: false
        val nextMuted = !currentMuted
        twilioCall?.mute(nextMuted)
        audioManager?.isMicrophoneMute = nextMuted
        ActiveCallStateBus.updateState { it.copy(isMuted = nextMuted) }
        return nextMuted
    }

    fun setRoute(target: CallAudioRoute) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val desiredType = when (target) {
                CallAudioRoute.SPEAKER -> CallEndpoint.TYPE_SPEAKER
                CallAudioRoute.BLUETOOTH -> CallEndpoint.TYPE_BLUETOOTH
                CallAudioRoute.EARPIECE -> CallEndpoint.TYPE_EARPIECE
            }
            val endpoint = availableEndpoints
                .filterIsInstance<CallEndpoint>()
                .firstOrNull { it.endpointType == desiredType }
            if (endpoint != null) {
                requestCallEndpointChange(endpoint, context.mainExecutor) {}
                ActiveCallStateBus.updateState { it.copy(audioRoute = target) }
                return
            }
        }

        @Suppress("DEPRECATION")
        val legacyRoute = when (target) {
            CallAudioRoute.SPEAKER -> CallAudioState.ROUTE_SPEAKER
            CallAudioRoute.BLUETOOTH -> CallAudioState.ROUTE_BLUETOOTH
            CallAudioRoute.EARPIECE -> CallAudioState.ROUTE_EARPIECE
        }
        @Suppress("DEPRECATION")
        setAudioRoute(legacyRoute)
        ActiveCallStateBus.updateState { it.copy(audioRoute = target) }
    }

    fun handOffToHoneyAi() {
        val sid = twilioCall?.sid ?: callSid
        ActiveCallStateBus.updateState {
            it.copy(lastStatusBanner = "Handing live call to Honey AI...")
        }
        scope.launch(Dispatchers.IO) {
            runCatching {
                container.authRepository.apiClient.api.handoffActiveCallToHoney(sid)
            }.onSuccess {
                ActiveCallStateBus.updateState {
                    it.copy(lastStatusBanner = "Honey AI took over call seamlessly")
                }
                twilioCall?.disconnect()
                teardown(DisconnectCause(DisconnectCause.LOCAL, "Handed to Honey AI"))
            }.onFailure { err ->
                ActiveCallStateBus.updateState {
                    it.copy(lastStatusBanner = "Honey handoff failed: ${err.message}")
                }
            }
        }
    }

    fun onRemoteCancelled() {
        teardown(DisconnectCause(DisconnectCause.MISSED))
    }

    private val twilioCallListener = object : Call.Listener {
        override fun onConnectFailure(call: Call, callException: CallException) {
            Log.e(TAG, "Twilio connect failure: ${callException.message}")
            teardown(DisconnectCause(DisconnectCause.ERROR, callException.message))
        }

        override fun onRinging(call: Call) {
            ActiveCallStateBus.updateState { it.copy(phase = ActiveCallPhase.DIALING_OUTBOUND) }
        }

        override fun onConnected(call: Call) {
            setActive()
            val liveSid = call.sid ?: callSid
            onCallConnectedInternal(liveSid)
        }

        override fun onReconnecting(call: Call, callException: CallException) {
            Log.w(TAG, "Weak signal reconnecting: ${callException.message}")
            ActiveCallStateBus.updateState {
                it.copy(
                    phase = ActiveCallPhase.RECONNECTING,
                    lastStatusBanner = "Weak signal detected — reconnecting..."
                )
            }
            maybeTriggerCellularSimFailover("reconnecting")
        }

        override fun onReconnected(call: Call) {
            ActiveCallStateBus.updateState {
                it.copy(phase = ActiveCallPhase.ACTIVE, lastStatusBanner = "Signal restored")
            }
        }

        override fun onDisconnected(call: Call, callException: CallException?) {
            val cause = if (callException != null) {
                DisconnectCause(DisconnectCause.ERROR, callException.message)
            } else {
                DisconnectCause(DisconnectCause.REMOTE)
            }
            teardown(cause)
        }

        override fun onCallQualityWarningsChanged(
            call: Call,
            currentWarnings: MutableSet<Call.CallQualityWarning>,
            previousWarnings: MutableSet<Call.CallQualityWarning>
        ) {
            if (currentWarnings.isNotEmpty()) {
                qualityWarningCount++
                if (qualityWarningCount >= 2) {
                    maybeTriggerCellularSimFailover(currentWarnings.joinToString(","))
                }
            }
        }
    }

    private fun onCallConnectedInternal(liveSid: String) {
        val startedRecording = localRecorder.start(
            callSid = liveSid,
            callerPhone = remotePhoneE164,
            onLivePcmChunk = { pcm ->
                container.copilotWsClient.sendPcmAudioChunk(pcm, track = "rep")
            }
        )

        ActiveCallStateBus.updateState {
            it.copy(
                callSid = liveSid,
                phase = ActiveCallPhase.ACTIVE,
                isLocalRecordingActive = startedRecording,
                startedAtEpochMs = System.currentTimeMillis()
            )
        }

        scope.launch(Dispatchers.IO) {
            val snap = container.widgetStateStore.getSnapshot()
            container.widgetStateStore.updateActiveCall(
                callSid = liveSid,
                summary = callerName,
                callerPhone = remotePhoneE164
            )
            GlanceWidgetRefresher.updateAllWidgets(context)

            container.copilotWsClient.connect(
                callSid = liveSid,
                callerPhone = remotePhoneE164,
                rhiveNumber = localDidE164,
                assignedUid = snap.userUid,
                onDossier = { dossier ->
                    ActiveCallStateBus.updateState { it.copy(dossier = dossier) }
                },
                onHint = { hint ->
                    ActiveCallStateBus.updateState { state ->
                        val updated = (listOf(hint) + state.copilotHints).distinctBy { it.id }.take(6)
                        state.copy(copilotHints = updated)
                    }
                }
            )
        }
    }

    /**
     * Weak-Signal Cellular SIM Failover trigger:
     * When roof LTE/5G packet loss causes Twilio WebRTC degradation, prompts/bridges onto the rep's
     * configured cellular SIM (`failoverCellE164`) — strictly respecting DND (never bypasses DND!).
     */
    private fun maybeTriggerCellularSimFailover(reason: String) {
        scope.launch(Dispatchers.IO) {
            val snap = container.widgetStateStore.getSnapshot()
            if (!snap.failoverCellEnabled || snap.presenceMode == PresenceMode.DND) {
                return@launch
            }
            val failoverCell = PhoneNumberUtils.normalizeToE164(snap.failoverCellE164) ?: return@launch
            val currentState = ActiveCallStateBus.activeCallState.value ?: return@launch
            if (currentState.isFailoverTriggered) return@launch

            Log.w(TAG, "Triggering weak-signal SIM failover ($reason) -> $failoverCell")
            ActiveCallStateBus.updateState {
                it.copy(
                    phase = ActiveCallPhase.FAILOVER_CELL_BRIDGE,
                    isFailoverTriggered = true,
                    lastStatusBanner = "Weak signal — SIM Failover ready (${PhoneNumberUtils.formatDisplay(failoverCell)})"
                )
            }
        }
    }

    private fun acquireVoipAudioFocus() {
        val am = audioManager ?: return
        am.mode = AudioManager.MODE_IN_COMMUNICATION
        val focusReq = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            .setAcceptsDelayedFocusGain(false)
            .build()
        audioFocusRequest = focusReq
        am.requestAudioFocus(focusReq)
    }

    private fun releaseVoipAudioFocus() {
        val am = audioManager ?: return
        audioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
        audioFocusRequest = null
        am.isMicrophoneMute = false
        am.mode = AudioManager.MODE_NORMAL
    }

    private fun teardown(cause: DisconnectCause) {
        localRecorder.stopAndUpload()
        container.copilotWsClient.disconnect(twilioCall?.sid ?: callSid)
        releaseVoipAudioFocus()

        if (ActiveCallStateBus.activeConnection === this) {
            ActiveCallStateBus.activeConnection = null
        }
        ActiveCallStateBus.publishState(null)

        // Run widget active-call reset on application-lived scope so scope.cancel() below
        // never cancels DataStore cleanup or HoneyShieldWidget refresh.
        container.appScope.launch {
            container.widgetStateStore.updateActiveCall(null, null, null)
            GlanceWidgetRefresher.updateAllWidgets(context)
        }

        setDisconnected(cause)
        destroy()
        onConnectionEnded(this)
        scope.cancel()
    }

    companion object {
        private const val TAG = "RhiveVoiceConnection"
    }
}
