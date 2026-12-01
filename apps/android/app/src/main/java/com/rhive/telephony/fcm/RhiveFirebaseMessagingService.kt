package com.rhive.telephony.fcm

import android.util.Log
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.rhive.telephony.RhiveTelephonyApp
import com.rhive.telephony.data.GlanceWidgetRefresher
import com.rhive.telephony.data.WidgetSyncWorker
import com.rhive.telephony.domain.FcmPushEvent
import com.rhive.telephony.domain.TwilioCallInviteParser
import com.rhive.telephony.telecom.ActiveCallStateBus
import com.twilio.voice.CallException
import com.twilio.voice.CallInvite
import com.twilio.voice.CancelledCallInvite
import com.twilio.voice.MessageListener
import com.twilio.voice.Voice
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * High-Priority Data-Only Firebase Cloud Messaging receiver for Google Pixel 8 Pro / Pixel 11 Pro.
 *
 * Handles two sovereign push workflows:
 *  (a) Twilio Voice `CallInvite` (and RHIVE `voip_incoming_call`) -> routes directly into
 *      `TelecomManager.addNewIncomingCall()` so locked screens ring natively with full-screen UI
 *      & truck Bluetooth/Android Auto audio without violating Android 14/15/16 background FGS limits.
 *  (b) `WIDGET_SYNC` / `widget_sync` -> updates DataStore & enqueues `WidgetSyncWorker` to call
 *      `updateAll(context)` on all 3 Pixel Glance widgets in real time.
 */
class RhiveFirebaseMessagingService : FirebaseMessagingService() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        val data = remoteMessage.data
        if (data.isEmpty()) return

        // Step 1: Give Twilio Voice Android SDK first crack at signed `twi_message_type` pushes
        val handledByTwilio = runCatching {
            Voice.handleMessage(
                this,
                data,
                object : MessageListener {
                    override fun onCallInvite(callInvite: CallInvite) {
                        handleTwilioCallInvite(callInvite, data)
                    }

                    override fun onCancelledCallInvite(
                        cancelledCallInvite: CancelledCallInvite,
                        callException: CallException?
                    ) {
                        Log.i(
                            TAG,
                            "CallInvite cancelled for ${cancelledCallInvite.callSid}: ${callException?.message}"
                        )
                        ActiveCallStateBus.cancelPendingInvite(cancelledCallInvite.callSid)
                    }
                }
            )
        }.getOrDefault(false)

        if (handledByTwilio) {
            return
        }

        // Step 2: Classify sovereign RHIVE data pushes (`WIDGET_SYNC`, `voip_incoming_call`)
        when (val event = TwilioCallInviteParser.parse(data)) {
            is FcmPushEvent.WidgetSync -> {
                handleWidgetSyncPush(event)
            }

            is FcmPushEvent.RhiveVoipIncomingCall -> {
                val container = RhiveTelephonyApp.from(applicationContext).container
                container.telecomRegistrar.reportIncomingCall(
                    callSid = event.callSid,
                    fromE164 = event.from,
                    toE164 = event.to,
                    callerName = event.callerName,
                    driveFolderUrl = event.driveFolderUrl
                )
            }

            is FcmPushEvent.TwilioCallCancel -> {
                ActiveCallStateBus.cancelPendingInvite(event.callSid)
            }

            is FcmPushEvent.TwilioCallInvite -> {
                // Fallback if SDK handleMessage returned false in dev/test harness
                val container = RhiveTelephonyApp.from(applicationContext).container
                container.telecomRegistrar.reportIncomingCall(
                    callSid = event.callSid,
                    fromE164 = event.from,
                    toE164 = event.to,
                    callerName = event.callerName,
                    driveFolderUrl = event.driveFolderUrl
                )
            }

            is FcmPushEvent.Unknown -> {
                Log.d(TAG, "Ignoring unrecognized FCM data payload type=${event.rawType}")
            }
        }
    }

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        Log.i(TAG, "FCM registration token rotated; syncing with /api/v2/me/devices & Twilio Voice SDK")
        val container = RhiveTelephonyApp.from(applicationContext).container
        serviceScope.launch {
            container.authRepository.registerFcmToken(token)
        }
    }

    private fun handleTwilioCallInvite(callInvite: CallInvite, rawData: Map<String, String>) {
        val parsed = TwilioCallInviteParser.parse(rawData) as? FcmPushEvent.TwilioCallInvite
        val callSid = callInvite.callSid
        val from = callInvite.from ?: parsed?.from ?: "Unknown"
        val to = callInvite.to ?: parsed?.to ?: ""
        val callerName = callInvite.customParameters["callerName"]
            ?: parsed?.callerName
            ?: from
        val driveUrl = callInvite.customParameters["driveFolderUrl"]
            ?: parsed?.driveFolderUrl

        ActiveCallStateBus.storePendingInvite(callSid, callInvite)

        val container = RhiveTelephonyApp.from(applicationContext).container
        val reported = container.telecomRegistrar.reportIncomingCall(
            callSid = callSid,
            fromE164 = from,
            toE164 = to,
            callerName = callerName,
            driveFolderUrl = driveUrl
        )
        if (!reported) {
            Log.w(TAG, "TelecomManager.addNewIncomingCall failed for $callSid")
        }
    }

    private fun handleWidgetSyncPush(event: FcmPushEvent.WidgetSync) {
        val container = RhiveTelephonyApp.from(applicationContext).container
        serviceScope.launch {
            if (event.presenceModeHint != null) {
                container.widgetStateStore.updatePresenceOptimistic(event.presenceModeHint)
                GlanceWidgetRefresher.updateAllWidgets(applicationContext)
            }
            WidgetSyncWorker.enqueueImmediate(applicationContext, reason = event.reason)
        }
    }

    companion object {
        private const val TAG = "RhiveFcmService"
    }
}
