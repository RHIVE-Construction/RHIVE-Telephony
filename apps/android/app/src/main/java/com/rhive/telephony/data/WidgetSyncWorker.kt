package com.rhive.telephony.data

import android.content.Context
import androidx.glance.appwidget.updateAll
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.rhive.telephony.RhiveTelephonyApp
import com.rhive.telephony.domain.PresenceMode
import com.rhive.telephony.widgets.HoneyShieldWidget
import com.rhive.telephony.widgets.HotLeadsApprovalsWidget
import com.rhive.telephony.widgets.QuickCallDispatchWidget
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * Helper to refresh all 3 Pixel Glance Home Screen Widgets cleanly after DataStore updates.
 */
object GlanceWidgetRefresher {
    suspend fun updateAllWidgets(context: Context) {
        runCatching { HoneyShieldWidget().updateAll(context) }
        runCatching { HotLeadsApprovalsWidget().updateAll(context) }
        runCatching { QuickCallDispatchWidget().updateAll(context) }
    }
}

/**
 * Background CoroutineWorker syncing `/api/v2/me` + `/api/v2/approvals` into Jetpack DataStore
 * and refreshing all 3 Pixel Glance Widgets (`HoneyShieldWidget`, `HotLeadsApprovalsWidget`,
 * `QuickCallDispatchWidget`). Triggered immediately on `WIDGET_SYNC` FCM data pushes and
 * periodically as a safety net.
 */
class WidgetSyncWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val container = RhiveTelephonyApp.from(applicationContext).container
        val authRepo = container.authRepository
        val store = container.widgetStateStore

        return try {
            val profile = authRepo.refreshTokenAndProfile()
            if (profile == null) {
                GlanceWidgetRefresher.updateAllWidgets(applicationContext)
                return Result.success()
            }

            val approvalsResponse = authRepo.apiClient.api.getApprovals(status = "pending", limit = 10)
            val domainApprovals = approvalsResponse.approvals.map { it.toDomain() }
            store.updatePendingApprovals(domainApprovals)

            GlanceWidgetRefresher.updateAllWidgets(applicationContext)
            Result.success()
        } catch (authErr: RhiveAuthException) {
            // Fail closed on 401/403 — do not retry endlessly
            GlanceWidgetRefresher.updateAllWidgets(applicationContext)
            Result.failure()
        } catch (err: Exception) {
            if (runAttemptCount < 3) Result.retry() else Result.failure()
        }
    }

    companion object {
        private const val UNIQUE_ONE_TIME = "rhive_widget_sync_immediate"
        private const val UNIQUE_PERIODIC = "rhive_widget_sync_periodic"

        fun enqueueImmediate(context: Context, reason: String = "fcm_widget_sync") {
            val request = OneTimeWorkRequestBuilder<WidgetSyncWorker>()
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .setInputData(workDataOf("reason" to reason))
                .build()

            WorkManager.getInstance(context).enqueueUniqueWork(
                UNIQUE_ONE_TIME,
                ExistingWorkPolicy.REPLACE,
                request
            )
        }

        fun schedulePeriodic(context: Context) {
            val request = PeriodicWorkRequestBuilder<WidgetSyncWorker>(30, TimeUnit.MINUTES)
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .build()

            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                UNIQUE_PERIODIC,
                ExistingPeriodicWorkPolicy.KEEP,
                request
            )
        }
    }
}

/**
 * Enqueued by `HoneyShieldWidget` 1-tap `ActionCallback` after optimistic DataStore update.
 * Sends `PATCH /api/v2/me/presence` to Cloud Run and reconciles state on completion.
 */
class PresenceToggleWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val targetModeRaw = inputData.getString(KEY_TARGET_MODE) ?: return Result.failure()
        val previousModeRaw = inputData.getString(KEY_PREVIOUS_MODE)
        val targetMode = PresenceMode.fromApiValue(targetModeRaw)

        val container = RhiveTelephonyApp.from(applicationContext).container
        val authRepo = container.authRepository
        val store = container.widgetStateStore

        return try {
            if (authRepo.getCurrentBearerToken().isNullOrBlank()) {
                authRepo.refreshTokenAndProfile()
            }
            authRepo.apiClient.api.updatePresence(
                PresenceUpdateRequestDto(presenceMode = targetMode.apiValue)
            )
            store.updatePresenceOptimistic(targetMode)
            GlanceWidgetRefresher.updateAllWidgets(applicationContext)
            Result.success()
        } catch (authErr: RhiveAuthException) {
            if (!previousModeRaw.isNullOrBlank()) {
                store.updatePresenceOptimistic(PresenceMode.fromApiValue(previousModeRaw))
                GlanceWidgetRefresher.updateAllWidgets(applicationContext)
            }
            Result.failure()
        } catch (err: Exception) {
            if (runAttemptCount < 3) Result.retry() else Result.failure()
        }
    }

    companion object {
        const val KEY_TARGET_MODE = "target_presence_mode"
        const val KEY_PREVIOUS_MODE = "previous_presence_mode"
        private const val UNIQUE_WORK = "rhive_presence_toggle"

        fun enqueue(context: Context, targetMode: PresenceMode, previousMode: PresenceMode) {
            val request = OneTimeWorkRequestBuilder<PresenceToggleWorker>()
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .setInputData(
                    workDataOf(
                        KEY_TARGET_MODE to targetMode.apiValue,
                        KEY_PREVIOUS_MODE to previousMode.apiValue
                    )
                )
                .build()

            WorkManager.getInstance(context).enqueueUniqueWork(
                UNIQUE_WORK,
                ExistingWorkPolicy.REPLACE,
                request
            )
        }
    }
}

/**
 * Enqueued by `HotLeadsApprovalsWidget` 1-tap `Approve` ActionCallback.
 * Executes `POST /api/v2/approvals/{id}/approve` and triggers full widget sync.
 */
class ApproveDraftWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val approvalId = inputData.getString(KEY_APPROVAL_ID)?.takeIf { it.isNotBlank() }
            ?: return Result.failure()

        val container = RhiveTelephonyApp.from(applicationContext).container
        val authRepo = container.authRepository

        return try {
            if (authRepo.getCurrentBearerToken().isNullOrBlank()) {
                authRepo.refreshTokenAndProfile()
            }
            authRepo.apiClient.api.approveDraft(id = approvalId)
            WidgetSyncWorker.enqueueImmediate(applicationContext, reason = "approval_executed")
            Result.success()
        } catch (authErr: RhiveAuthException) {
            WidgetSyncWorker.enqueueImmediate(applicationContext, reason = "approval_auth_error")
            Result.failure()
        } catch (err: Exception) {
            if (runAttemptCount < 3) {
                Result.retry()
            } else {
                WidgetSyncWorker.enqueueImmediate(applicationContext, reason = "approval_failed_sync")
                Result.failure()
            }
        }
    }

    companion object {
        const val KEY_APPROVAL_ID = "approval_id"

        fun enqueue(context: Context, approvalId: String) {
            val request = OneTimeWorkRequestBuilder<ApproveDraftWorker>()
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .setInputData(workDataOf(KEY_APPROVAL_ID to approvalId))
                .build()

            WorkManager.getInstance(context).enqueueUniqueWork(
                "rhive_approve_$approvalId",
                ExistingWorkPolicy.KEEP,
                request
            )
        }
    }
}

/**
 * Resilient retry worker for Zero-Tax Local Audio Recording uploads when roof cellular signal drops
 * mid-upload. Cleans up local cache WAV file ONLY after confirmed HTTP 200 Drive backup.
 */
class RecordingUploadWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val callSid = inputData.getString(KEY_CALL_SID) ?: return Result.failure()
        val callerPhone = inputData.getString(KEY_CALLER_PHONE) ?: "Unknown_Phone"
        val durationSec = inputData.getInt(KEY_DURATION_SEC, 1)
        val filePath = inputData.getString(KEY_FILE_PATH) ?: return Result.failure()

        val wavFile = File(filePath)
        if (!wavFile.exists() || wavFile.length() <= 44L) {
            return Result.success()
        }

        val container = RhiveTelephonyApp.from(applicationContext).container
        val authRepo = container.authRepository

        return try {
            if (authRepo.getCurrentBearerToken().isNullOrBlank()) {
                authRepo.refreshTokenAndProfile()
            }
            val resp = authRepo.apiClient.uploadWavRecording(
                callSid = callSid,
                callerPhone = callerPhone,
                durationSec = durationSec,
                wavFile = wavFile
            )
            if (resp.success) {
                wavFile.delete()
                Result.success()
            } else {
                if (runAttemptCount < 5) Result.retry() else Result.failure()
            }
        } catch (authErr: RhiveAuthException) {
            Result.failure()
        } catch (err: Exception) {
            if (runAttemptCount < 5) Result.retry() else Result.failure()
        }
    }

    companion object {
        const val KEY_CALL_SID = "call_sid"
        const val KEY_CALLER_PHONE = "caller_phone"
        const val KEY_DURATION_SEC = "duration_sec"
        const val KEY_FILE_PATH = "file_path"

        fun enqueue(
            context: Context,
            callSid: String,
            callerPhone: String,
            durationSec: Int,
            wavFile: File
        ) {
            val request = OneTimeWorkRequestBuilder<RecordingUploadWorker>()
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .setInputData(
                    workDataOf(
                        KEY_CALL_SID to callSid,
                        KEY_CALLER_PHONE to callerPhone,
                        KEY_DURATION_SEC to durationSec,
                        KEY_FILE_PATH to wavFile.absolutePath
                    )
                )
                .build()

            WorkManager.getInstance(context).enqueueUniqueWork(
                "rhive_rec_upload_$callSid",
                ExistingWorkPolicy.KEEP,
                request
            )
        }
    }
}
