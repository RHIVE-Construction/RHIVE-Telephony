package com.rhive.telephony.telecom

import android.app.Notification
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.telecom.Connection
import android.telecom.ConnectionRequest
import android.telecom.ConnectionService
import android.telecom.DisconnectCause
import android.telecom.PhoneAccountHandle
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.rhive.telephony.R
import com.rhive.telephony.RhiveTelephonyApp
import com.rhive.telephony.domain.PhoneNumberUtils
import com.rhive.telephony.ui.MainActivity
import kotlinx.coroutines.runBlocking
import java.util.Collections

/**
 * Android Telecom `ConnectionService` (`BIND_TELECOM_CONNECTION_SERVICE`,
 * `android:foregroundServiceType="phoneCall"`).
 *
 * Bridges Pixel 8 Pro / Pixel 11 Pro native call framework with Twilio Voice Android SDK,
 * keeping VoIP media & Zero-Tax local recording alive under Android 14/15/16 FGS rules.
 */
class RhiveVoiceConnectionService : ConnectionService() {

    private val activeConnections = Collections.synchronizedSet(mutableSetOf<RhiveVoiceConnection>())

    override fun onCreateIncomingConnection(
        connectionManagerPhoneAccount: PhoneAccountHandle?,
        request: ConnectionRequest
    ): Connection {
        val extras = request.extras
        val callSid = extras?.getString(TelecomAccountRegistrar.EXTRA_CALL_SID)
            ?: "in_${System.currentTimeMillis()}"
        val from = extras?.getString(TelecomAccountRegistrar.EXTRA_FROM_E164)
            ?: request.address?.schemeSpecificPart
            ?: "Unknown"
        val to = extras?.getString(TelecomAccountRegistrar.EXTRA_TO_E164) ?: "+18398676637"
        val callerName = extras?.getString(TelecomAccountRegistrar.EXTRA_CALLER_NAME)
            ?: PhoneNumberUtils.formatDisplay(from)
        val driveUrl = extras?.getString(TelecomAccountRegistrar.EXTRA_DRIVE_FOLDER_URL)
        val invite = ActiveCallStateBus.consumePendingInvite(callSid)

        val connection = RhiveVoiceConnection(
            context = applicationContext,
            callSid = callSid,
            remotePhoneE164 = from,
            localDidE164 = to,
            callerName = callerName,
            isIncoming = true,
            incomingInvite = invite,
            driveFolderUrl = driveUrl,
            onConnectionEnded = ::handleConnectionEnded
        )

        activeConnections.add(connection)
        connection.setRinging()
        promoteToPhoneCallForeground(callerName, from)
        return connection
    }

    override fun onCreateIncomingConnectionFailed(
        connectionManagerPhoneAccount: PhoneAccountHandle?,
        request: ConnectionRequest?
    ) {
        super.onCreateIncomingConnectionFailed(connectionManagerPhoneAccount, request)
        Log.w(TAG, "System rejected incoming self-managed VoIP connection")
    }

    override fun onCreateOutgoingConnection(
        connectionManagerPhoneAccount: PhoneAccountHandle?,
        request: ConnectionRequest
    ): Connection {
        val extras = request.extras
        val target = extras?.getString(TelecomAccountRegistrar.EXTRA_TO_E164)
            ?: request.address?.schemeSpecificPart
            ?: ""
        val targetE164 = PhoneNumberUtils.normalizeToE164(target) ?: target
        val fromDid = extras?.getString(TelecomAccountRegistrar.EXTRA_FROM_E164) ?: "+18398676637"
        val callerName = extras?.getString(TelecomAccountRegistrar.EXTRA_CALLER_NAME)
            ?: PhoneNumberUtils.formatDisplay(targetE164)

        val container = RhiveTelephonyApp.from(applicationContext).container
        val voiceToken = runBlocking { container.widgetStateStore.getSnapshot().voiceToken }
        if (voiceToken.isNullOrBlank()) {
            Log.e(TAG, "Cannot place outgoing Twilio VoIP call: missing voiceToken")
            return Connection.createFailedConnection(
                DisconnectCause(DisconnectCause.ERROR, "Missing Twilio Voice Access Token")
            )
        }

        val callSid = "out_${System.currentTimeMillis()}"
        val connection = RhiveVoiceConnection(
            context = applicationContext,
            callSid = callSid,
            remotePhoneE164 = targetE164,
            localDidE164 = fromDid,
            callerName = callerName,
            isIncoming = false,
            onConnectionEnded = ::handleConnectionEnded
        )

        activeConnections.add(connection)
        promoteToPhoneCallForeground(callerName, targetE164)
        connection.startOutgoingTwilioCall(voiceToken)
        return connection
    }

    override fun onCreateOutgoingConnectionFailed(
        connectionManagerPhoneAccount: PhoneAccountHandle?,
        request: ConnectionRequest?
    ) {
        super.onCreateOutgoingConnectionFailed(connectionManagerPhoneAccount, request)
        Log.w(TAG, "System rejected outgoing self-managed VoIP connection")
    }

    private fun handleConnectionEnded(connection: RhiveVoiceConnection) {
        activeConnections.remove(connection)
        if (activeConnections.isEmpty()) {
            runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
        }
    }

    private fun promoteToPhoneCallForeground(callerName: String, remoteE164: String) {
        val notification = buildOngoingCallNotification(callerName, remoteE164)
        val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL
        } else {
            0
        }
        runCatching {
            ServiceCompat.startForeground(
                this,
                ONGOING_CALL_NOTIFICATION_ID,
                notification,
                fgsType
            )
        }.onFailure { err ->
            Log.w(TAG, "startForeground(phoneCall) warning: ${err.message}")
        }
    }

    private fun buildOngoingCallNotification(callerName: String, remoteE164: String): Notification {
        val openCallIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            data = android.net.Uri.parse("rhive://call")
        }
        val pendingIntent = PendingIntent.getActivity(
            this,
            1001,
            openCallIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, RhiveTelephonyApp.CHANNEL_ONGOING_CALL)
            .setSmallIcon(R.drawable.ic_rhive_phone)
            .setContentTitle("RHIVE Call · $callerName")
            .setContentText("${PhoneNumberUtils.formatDisplay(remoteE164)} · Zero-Tax Audio Active")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setOngoing(true)
            .setContentIntent(pendingIntent)
            .build()
    }

    companion object {
        private const val TAG = "RhiveConnectionService"
        private const val ONGOING_CALL_NOTIFICATION_ID = 4201
    }
}
