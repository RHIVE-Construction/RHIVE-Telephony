package com.rhive.telephony.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.rhive.telephony.domain.ApprovalDraft
import com.rhive.telephony.domain.PresenceMode
import com.rhive.telephony.domain.SpeedDialContact
import com.rhive.telephony.domain.UserRole
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

private val Context.rhiveWidgetDataStore: DataStore<Preferences> by preferencesDataStore(
    name = "rhive_widget_state"
)

/**
 * Lightweight, bitmap-free snapshot persisted in Jetpack Preferences DataStore.
 * Strictly respects Glance RemoteViews memory rules (text/enums/compact JSON only).
 */
data class WidgetStateSnapshot(
    val presenceMode: PresenceMode = PresenceMode.RING_ME,
    val activeCallSid: String? = null,
    val activeCallSummary: String? = null,
    val activeCallerPhone: String? = null,
    val pendingApprovals: List<ApprovalDraft> = emptyList(),
    val speedDials: List<SpeedDialContact> = DEFAULT_SPEED_DIALS,
    val assignedNumbers: List<String> = DEFAULT_RHIVE_NUMBERS,
    val selectedFromNumber: String = "+18398676637",
    val failoverCellEnabled: Boolean = true,
    val failoverCellE164: String? = null,
    val fcmToken: String? = null,
    val fcmRegistered: Boolean = false,
    val voiceToken: String? = null,
    val userUid: String = "",
    val userEmail: String = "",
    val userDisplayName: String = "",
    val userRole: UserRole = UserRole.FIELD_REP,
    val lastSyncEpochMs: Long = 0L
) {
    val isInActiveCall: Boolean
        get() = !activeCallSid.isNullOrBlank()

    companion object {
        val DEFAULT_RHIVE_NUMBERS = listOf(
            "+18398676637", // Live Twilio Honey AI Sovereign Line
            "+17438876637", // Wave 0 Canary
            "+18014491451", // Michael Direct
            "+18014410024", // Kara Direct
            "+14354176637"  // Main Office
        )

        val DEFAULT_SPEED_DIALS = listOf(
            SpeedDialContact(
                id = "kara",
                label = "Kara",
                subtitle = "Ops & Billing",
                phoneE164 = "+18014410024",
                isPinnedJob = false
            ),
            SpeedDialContact(
                id = "main_office",
                label = "Main Office",
                subtitle = "RHIVE HQ",
                phoneE164 = "+14354176637",
                isPinnedJob = false
            ),
            SpeedDialContact(
                id = "pinned_job",
                label = "Pinned Job",
                subtitle = "Wasatch Roof",
                phoneE164 = "+18398676637",
                isPinnedJob = true
            )
        )
    }
}

/**
 * Single Source of Truth for all 3 Pixel Glance Home Screen Widgets and App Settings.
 * Zero heavy bitmaps stored; all collections are capped and compactly JSON-encoded.
 */
class WidgetStateStore(private val context: Context) {

    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    private object Keys {
        val PRESENCE_MODE = stringPreferencesKey("presence_mode")
        val ACTIVE_CALL_SID = stringPreferencesKey("active_call_sid")
        val ACTIVE_CALL_SUMMARY = stringPreferencesKey("active_call_summary")
        val ACTIVE_CALLER_PHONE = stringPreferencesKey("active_caller_phone")
        val PENDING_APPROVALS_JSON = stringPreferencesKey("pending_approvals_json")
        val SPEED_DIALS_JSON = stringPreferencesKey("speed_dials_json")
        val ASSIGNED_NUMBERS_JSON = stringPreferencesKey("assigned_numbers_json")
        val SELECTED_FROM_NUMBER = stringPreferencesKey("selected_from_number")
        val FAILOVER_CELL_ENABLED = booleanPreferencesKey("failover_cell_enabled")
        val FAILOVER_CELL_E164 = stringPreferencesKey("failover_cell_e164")
        val FCM_TOKEN = stringPreferencesKey("fcm_token")
        val FCM_REGISTERED = booleanPreferencesKey("fcm_registered")
        val VOICE_TOKEN = stringPreferencesKey("voice_token")
        val USER_UID = stringPreferencesKey("user_uid")
        val USER_EMAIL = stringPreferencesKey("user_email")
        val USER_DISPLAY_NAME = stringPreferencesKey("user_display_name")
        val USER_ROLE = stringPreferencesKey("user_role")
        val LAST_SYNC_EPOCH_MS = longPreferencesKey("last_sync_epoch_ms")
    }

    val stateFlow: Flow<WidgetStateSnapshot> = context.rhiveWidgetDataStore.data.map { prefs ->
        decodeSnapshot(prefs)
    }

    suspend fun getSnapshot(): WidgetStateSnapshot {
        return decodeSnapshot(context.rhiveWidgetDataStore.data.first())
    }

    suspend fun updatePresenceOptimistic(mode: PresenceMode) {
        context.rhiveWidgetDataStore.edit { prefs ->
            prefs[Keys.PRESENCE_MODE] = mode.apiValue
            prefs[Keys.LAST_SYNC_EPOCH_MS] = System.currentTimeMillis()
        }
    }

    suspend fun updateActiveCall(callSid: String?, summary: String?, callerPhone: String?) {
        context.rhiveWidgetDataStore.edit { prefs ->
            if (callSid.isNullOrBlank()) {
                prefs.remove(Keys.ACTIVE_CALL_SID)
                prefs.remove(Keys.ACTIVE_CALL_SUMMARY)
                prefs.remove(Keys.ACTIVE_CALLER_PHONE)
            } else {
                prefs[Keys.ACTIVE_CALL_SID] = callSid
                prefs[Keys.ACTIVE_CALL_SUMMARY] = summary ?: "Active Call"
                prefs[Keys.ACTIVE_CALLER_PHONE] = callerPhone ?: ""
            }
        }
    }

    suspend fun updatePendingApprovals(approvals: List<ApprovalDraft>) {
        // Cap to top 10 in DataStore (Widget #2 renders top 3) to keep RemoteViews lean
        val capped = approvals.filter { it.status == "pending" }.take(10)
        context.rhiveWidgetDataStore.edit { prefs ->
            prefs[Keys.PENDING_APPROVALS_JSON] = json.encodeToString(capped)
            prefs[Keys.LAST_SYNC_EPOCH_MS] = System.currentTimeMillis()
        }
    }

    suspend fun removeApprovalOptimistic(approvalId: String) {
        context.rhiveWidgetDataStore.edit { prefs ->
            val current = decodeApprovals(prefs[Keys.PENDING_APPROVALS_JSON])
            val remaining = current.filterNot { it.id == approvalId }
            prefs[Keys.PENDING_APPROVALS_JSON] = json.encodeToString(remaining)
            prefs[Keys.LAST_SYNC_EPOCH_MS] = System.currentTimeMillis()
        }
    }

    suspend fun updateFromMeResponse(me: MeResponseDto) {
        val profile = me.toDomainProfile()
        context.rhiveWidgetDataStore.edit { prefs ->
            prefs[Keys.PRESENCE_MODE] = profile.presenceMode.apiValue
            prefs[Keys.USER_UID] = profile.uid
            prefs[Keys.USER_EMAIL] = profile.email
            prefs[Keys.USER_DISPLAY_NAME] = profile.displayName
            prefs[Keys.USER_ROLE] = profile.role.apiValue
            if (profile.assignedNumberIds.isNotEmpty()) {
                prefs[Keys.ASSIGNED_NUMBERS_JSON] = json.encodeToString(profile.assignedNumberIds)
                if (prefs[Keys.SELECTED_FROM_NUMBER].isNullOrBlank()) {
                    prefs[Keys.SELECTED_FROM_NUMBER] = profile.assignedNumberIds.first()
                }
            }
            if (!profile.failoverCellE164.isNullOrBlank()) {
                prefs[Keys.FAILOVER_CELL_E164] = profile.failoverCellE164
            }
            if (!profile.voiceToken.isNullOrBlank()) {
                prefs[Keys.VOICE_TOKEN] = profile.voiceToken
            }
            prefs[Keys.LAST_SYNC_EPOCH_MS] = System.currentTimeMillis()
        }
    }

    suspend fun updateSelectedFromNumber(e164: String) {
        context.rhiveWidgetDataStore.edit { prefs ->
            prefs[Keys.SELECTED_FROM_NUMBER] = e164
        }
    }

    suspend fun updateFailoverCellEnabled(enabled: Boolean) {
        context.rhiveWidgetDataStore.edit { prefs ->
            prefs[Keys.FAILOVER_CELL_ENABLED] = enabled
        }
    }

    suspend fun updateFcmStatus(token: String, registered: Boolean) {
        context.rhiveWidgetDataStore.edit { prefs ->
            prefs[Keys.FCM_TOKEN] = token
            prefs[Keys.FCM_REGISTERED] = registered
        }
    }

    suspend fun updateSpeedDials(contacts: List<SpeedDialContact>) {
        context.rhiveWidgetDataStore.edit { prefs ->
            prefs[Keys.SPEED_DIALS_JSON] = json.encodeToString(contacts.take(4))
        }
    }

    suspend fun clearSession() {
        context.rhiveWidgetDataStore.edit { prefs ->
            prefs.remove(Keys.VOICE_TOKEN)
            prefs.remove(Keys.USER_UID)
            prefs.remove(Keys.USER_EMAIL)
            prefs.remove(Keys.USER_DISPLAY_NAME)
            prefs.remove(Keys.USER_ROLE)
            prefs.remove(Keys.PENDING_APPROVALS_JSON)
            prefs.remove(Keys.ACTIVE_CALL_SID)
            prefs.remove(Keys.ACTIVE_CALL_SUMMARY)
            prefs.remove(Keys.ACTIVE_CALLER_PHONE)
            prefs[Keys.FCM_REGISTERED] = false
        }
    }

    private fun decodeSnapshot(prefs: Preferences): WidgetStateSnapshot {
        val approvals = decodeApprovals(prefs[Keys.PENDING_APPROVALS_JSON])
        val speedDials = prefs[Keys.SPEED_DIALS_JSON]?.let { raw ->
            runCatching { json.decodeFromString<List<SpeedDialContact>>(raw) }.getOrNull()
        }?.ifEmpty { null } ?: WidgetStateSnapshot.DEFAULT_SPEED_DIALS

        val assignedNumbers = prefs[Keys.ASSIGNED_NUMBERS_JSON]?.let { raw ->
            runCatching { json.decodeFromString<List<String>>(raw) }.getOrNull()
        }?.ifEmpty { null } ?: WidgetStateSnapshot.DEFAULT_RHIVE_NUMBERS

        return WidgetStateSnapshot(
            presenceMode = PresenceMode.fromApiValue(prefs[Keys.PRESENCE_MODE]),
            activeCallSid = prefs[Keys.ACTIVE_CALL_SID],
            activeCallSummary = prefs[Keys.ACTIVE_CALL_SUMMARY],
            activeCallerPhone = prefs[Keys.ACTIVE_CALLER_PHONE],
            pendingApprovals = approvals,
            speedDials = speedDials,
            assignedNumbers = assignedNumbers,
            selectedFromNumber = prefs[Keys.SELECTED_FROM_NUMBER] ?: assignedNumbers.first(),
            failoverCellEnabled = prefs[Keys.FAILOVER_CELL_ENABLED] ?: true,
            failoverCellE164 = prefs[Keys.FAILOVER_CELL_E164],
            fcmToken = prefs[Keys.FCM_TOKEN],
            fcmRegistered = prefs[Keys.FCM_REGISTERED] ?: false,
            voiceToken = prefs[Keys.VOICE_TOKEN],
            userUid = prefs[Keys.USER_UID] ?: "",
            userEmail = prefs[Keys.USER_EMAIL] ?: "",
            userDisplayName = prefs[Keys.USER_DISPLAY_NAME] ?: "",
            userRole = UserRole.fromApiValue(prefs[Keys.USER_ROLE]),
            lastSyncEpochMs = prefs[Keys.LAST_SYNC_EPOCH_MS] ?: 0L
        )
    }

    private fun decodeApprovals(raw: String?): List<ApprovalDraft> {
        if (raw.isNullOrBlank()) return emptyList()
        return runCatching { json.decodeFromString<List<ApprovalDraft>>(raw) }
            .getOrDefault(emptyList())
    }
}
