package com.rhive.telephony

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.RingtoneManager
import com.rhive.telephony.data.AuthRepository
import com.rhive.telephony.data.CoPilotWebSocketClient
import com.rhive.telephony.data.WidgetStateStore
import com.rhive.telephony.data.WidgetSyncWorker
import com.rhive.telephony.telecom.TelecomAccountRegistrar
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/**
 * Lightweight DI container shared across Activities, ConnectionService, FCM, WorkManager, and Glance.
 */
class RhiveAppContainer(context: Context) {
    /**
     * Application-lived scope used for post-call Zero-Tax WAV Drive uploads and Glance widget
     * cleanup so teardown of an individual VoIP Connection never cancels in-flight archival.
     */
    val appScope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val widgetStateStore: WidgetStateStore = WidgetStateStore(context.applicationContext)
    val authRepository: AuthRepository = AuthRepository(
        context = context.applicationContext,
        widgetStateStore = widgetStateStore
    )
    val telecomRegistrar: TelecomAccountRegistrar = TelecomAccountRegistrar(context.applicationContext)
    val copilotWsClient: CoPilotWebSocketClient = CoPilotWebSocketClient(
        okHttpClient = authRepository.apiClient.okHttpClient,
        tokenProvider = { authRepository.getCurrentBearerToken() }
    )
}

/**
 * Application entry point for RHIVE Sovereign Telephony OS (Google Pixel 8 Pro / Pixel 11 Pro).
 */
class RhiveTelephonyApp : Application() {

    lateinit var container: RhiveAppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        container = RhiveAppContainer(this)
        createNotificationChannels()
        container.telecomRegistrar.registerPhoneAccount()
        WidgetSyncWorker.schedulePeriodic(this)
    }

    private fun createNotificationChannels() {
        val manager = getSystemService(NotificationManager::class.java) ?: return

        val ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
        val ringtoneAttrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()

        val incomingChannel = NotificationChannel(
            CHANNEL_INCOMING_CALL,
            "Incoming RHIVE VoIP Calls",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Full-screen ringing notifications for Pixel 8 Pro / 11 Pro locked screen"
            enableVibration(true)
            setSound(ringtoneUri, ringtoneAttrs)
            lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
        }

        val ongoingChannel = NotificationChannel(
            CHANNEL_ONGOING_CALL,
            "Active RHIVE VoIP Call",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Foreground phoneCall service notification keeping VoIP & Zero-Tax recording alive"
            setShowBadge(false)
        }

        val approvalsChannel = NotificationChannel(
            CHANNEL_APPROVALS,
            "Guarded Autopilot Approvals",
            NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
            description = "Hot leads and 1-tap AI draft alerts"
        }

        manager.createNotificationChannels(
            listOf(incomingChannel, ongoingChannel, approvalsChannel)
        )
    }

    companion object {
        const val CHANNEL_INCOMING_CALL = "rhive_voip_incoming"
        const val CHANNEL_ONGOING_CALL = "rhive_voip_ongoing"
        const val CHANNEL_APPROVALS = "rhive_approvals"

        fun from(context: Context): RhiveTelephonyApp {
            return context.applicationContext as RhiveTelephonyApp
        }
    }
}
