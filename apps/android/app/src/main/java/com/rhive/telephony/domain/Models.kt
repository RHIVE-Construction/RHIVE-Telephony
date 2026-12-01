package com.rhive.telephony.domain

import kotlinx.serialization.Serializable

/**
 * RHIVE Sovereign Telephony OS — Presence State Machine.
 * Cyclic 1-tap order on Pixel Glance Widget #1 & App Top Pill:
 *   ring_me -> honey_shield ("On Roof") -> dnd -> ring_me
 */
enum class PresenceMode(
    val apiValue: String,
    val shortLabel: String,
    val displayLabel: String,
    val subtitle: String
) {
    RING_ME(
        apiValue = "ring_me",
        shortLabel = "RING ME",
        displayLabel = "Ring Me",
        subtitle = "Pixel + Chrome ring 15s, then Honey AI"
    ),
    HONEY_SHIELD(
        apiValue = "honey_shield",
        shortLabel = "ON ROOF",
        displayLabel = "On Roof · Honey Shield",
        subtitle = "Honey AI answers & qualifies immediately"
    ),
    DND(
        apiValue = "dnd",
        shortLabel = "DND",
        displayLabel = "Do Not Disturb",
        subtitle = "Silent — Honey captures all calls (no cell failover)"
    );

    fun next(): PresenceMode = when (this) {
        RING_ME -> HONEY_SHIELD
        HONEY_SHIELD -> DND
        DND -> RING_ME
    }

    companion object {
        fun fromApiValue(raw: String?): PresenceMode {
            val normalized = raw?.trim()?.lowercase() ?: return RING_ME
            return entries.firstOrNull { it.apiValue == normalized } ?: RING_ME
        }
    }
}

/**
 * 3-Tier RBAC matching Firestore rules & /api/v2/me backend middleware.
 * Fails closed to FIELD_REP (lowest privilege) on unknown role strings.
 */
enum class UserRole(
    val apiValue: String,
    val badgeLabel: String,
    val rank: Int
) {
    OWNER_ADMIN("owner_admin", "OWNER ADMIN", 3),
    OFFICE_DISPATCHER("office_dispatcher", "DISPATCHER", 2),
    FIELD_REP("field_rep", "FIELD REP", 1);

    fun canManageTeam(): Boolean = this == OWNER_ADMIN

    fun canConfigureDidRouting(): Boolean = this == OWNER_ADMIN

    fun canViewAllApprovals(): Boolean = this == OWNER_ADMIN || this == OFFICE_DISPATCHER

    fun canApproveItem(userUid: String, assignedToUid: String?): Boolean {
        if (canViewAllApprovals()) return true
        if (userUid.isBlank() || assignedToUid.isNullOrBlank()) return false
        return userUid == assignedToUid
    }

    fun canTriggerHoneyDispatch(): Boolean = true

    companion object {
        fun fromApiValue(raw: String?): UserRole {
            val normalized = raw?.trim()?.lowercase() ?: return FIELD_REP
            return entries.firstOrNull { it.apiValue == normalized } ?: FIELD_REP
        }
    }
}

/**
 * Pure Kotlin E.164 normalizer & formatter for US / North American and international numbers.
 */
object PhoneNumberUtils {
    private val E164_REGEX = Regex("^\\+[1-9]\\d{7,14}$")

    fun normalizeToE164(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        val trimmed = raw.trim()
        val hasLeadingPlus = trimmed.startsWith("+")
        val digitsOnly = trimmed.filter { it.isDigit() }
        if (digitsOnly.isEmpty()) return null

        val candidate = when {
            hasLeadingPlus -> "+$digitsOnly"
            digitsOnly.length == 10 -> "+1$digitsOnly"
            digitsOnly.length == 11 && digitsOnly.startsWith("1") -> "+$digitsOnly"
            digitsOnly.length in 11..15 -> "+$digitsOnly"
            else -> return null
        }

        return if (isValidE164(candidate)) candidate else null
    }

    fun isValidE164(phone: String?): Boolean {
        if (phone.isNullOrBlank()) return false
        return E164_REGEX.matches(phone.trim())
    }

    fun formatDisplay(raw: String?): String {
        if (raw.isNullOrBlank()) return "Unknown"
        val normalized = normalizeToE164(raw) ?: return raw.trim()
        return if (normalized.startsWith("+1") && normalized.length == 12) {
            val area = normalized.substring(2, 5)
            val prefix = normalized.substring(5, 8)
            val line = normalized.substring(8, 12)
            "($area) $prefix-$line"
        } else {
            normalized
        }
    }
}

/**
 * Classified high-priority FCM data-only push payload.
 */
sealed class FcmPushEvent {
    data class TwilioCallInvite(
        val callSid: String,
        val from: String,
        val to: String,
        val callerName: String?,
        val driveFolderUrl: String?,
        val customParameters: Map<String, String>
    ) : FcmPushEvent()

    data class TwilioCallCancel(
        val callSid: String
    ) : FcmPushEvent()

    data class RhiveVoipIncomingCall(
        val callSid: String,
        val from: String,
        val to: String,
        val callerName: String?,
        val driveFolderUrl: String?,
        val priority: String
    ) : FcmPushEvent()

    data class WidgetSync(
        val reason: String,
        val presenceModeHint: PresenceMode?,
        val pendingApprovalsCountHint: Int?
    ) : FcmPushEvent()

    data class Unknown(val rawType: String?) : FcmPushEvent()
}

/**
 * Pure Kotlin FCM payload classifier supporting:
 *  1) Native Twilio Voice Android SDK pushes (`twi_message_type=twilio.voice.call` / `twilio.voice.cancel`)
 *  2) RHIVE Sovereign VoIP wakeup pushes (`type=voip_incoming_call`)
 *  3) Real-time Pixel Glance Widget sync pushes (`type=WIDGET_SYNC` or `type=widget_sync`)
 */
object TwilioCallInviteParser {

    fun parse(data: Map<String, String>): FcmPushEvent {
        if (data.isEmpty()) return FcmPushEvent.Unknown(null)

        val twiMessageType = data["twi_message_type"]?.trim()?.lowercase()
        if (twiMessageType == "twilio.voice.call") {
            val callSid = data["twi_call_sid"]?.trim().orEmpty()
            if (callSid.isBlank()) return FcmPushEvent.Unknown(twiMessageType)
            val fromRaw = data["twi_from"]?.trim().orEmpty()
            val toRaw = data["twi_to"]?.trim().orEmpty()
            val customParams = parseQueryEncodedParams(data["twi_params"])
            val callerName = customParams["callerName"]
                ?: customParams["caller_name"]
                ?: data["callerName"]
                ?: data["caller_name"]
            val driveUrl = customParams["driveFolderUrl"]
                ?: customParams["drive_folder_url"]
                ?: data["driveFolderUrl"]

            return FcmPushEvent.TwilioCallInvite(
                callSid = callSid,
                from = PhoneNumberUtils.normalizeToE164(fromRaw) ?: fromRaw.ifBlank { "Unknown" },
                to = PhoneNumberUtils.normalizeToE164(toRaw) ?: toRaw,
                callerName = callerName?.takeIf { it.isNotBlank() },
                driveFolderUrl = driveUrl?.takeIf { it.isNotBlank() },
                customParameters = customParams
            )
        }

        if (twiMessageType == "twilio.voice.cancel") {
            val callSid = data["twi_call_sid"]?.trim().orEmpty()
            return if (callSid.isNotBlank()) {
                FcmPushEvent.TwilioCallCancel(callSid)
            } else {
                FcmPushEvent.Unknown(twiMessageType)
            }
        }

        val type = data["type"]?.trim()?.lowercase()
        return when (type) {
            "widget_sync" -> {
                val presenceHint = data["presenceMode"]?.takeIf { it.isNotBlank() }?.let {
                    PresenceMode.fromApiValue(it)
                }
                val pendingCount = data["pendingCount"]?.toIntOrNull()
                    ?: data["pendingApprovalsCount"]?.toIntOrNull()
                FcmPushEvent.WidgetSync(
                    reason = data["reason"]?.ifBlank { "fcm_push" } ?: "fcm_push",
                    presenceModeHint = presenceHint,
                    pendingApprovalsCountHint = pendingCount
                )
            }

            "voip_incoming_call" -> {
                val callSid = data["callSid"]?.trim() ?: data["call_sid"]?.trim() ?: ""
                if (callSid.isBlank()) return FcmPushEvent.Unknown(type)
                val fromRaw = data["from"] ?: data["callerPhone"] ?: ""
                val toRaw = data["to"] ?: data["rhiveNumber"] ?: ""
                FcmPushEvent.RhiveVoipIncomingCall(
                    callSid = callSid,
                    from = PhoneNumberUtils.normalizeToE164(fromRaw) ?: fromRaw.ifBlank { "Unknown" },
                    to = PhoneNumberUtils.normalizeToE164(toRaw) ?: toRaw,
                    callerName = (data["callerName"] ?: data["contactName"])?.takeIf { it.isNotBlank() },
                    driveFolderUrl = data["driveFolderUrl"]?.takeIf { it.isNotBlank() },
                    priority = data["priority"]?.ifBlank { "high" } ?: "high"
                )
            }

            else -> FcmPushEvent.Unknown(type ?: twiMessageType)
        }
    }

    internal fun parseQueryEncodedParams(rawParams: String?): Map<String, String> {
        if (rawParams.isNullOrBlank()) return emptyMap()
        val result = linkedMapOf<String, String>()
        rawParams.split("&").forEach { pair ->
            if (pair.isBlank()) return@forEach
            val idx = pair.indexOf('=')
            if (idx > 0) {
                val key = decodePercent(pair.substring(0, idx).trim())
                val value = decodePercent(pair.substring(idx + 1).trim())
                if (key.isNotBlank()) {
                    result[key] = value
                }
            }
        }
        return result
    }

    private fun decodePercent(input: String): String {
        val sb = StringBuilder(input.length)
        var i = 0
        while (i < input.length) {
            val c = input[i]
            when {
                c == '+' -> {
                    sb.append(' ')
                    i++
                }
                c == '%' && i + 2 < input.length -> {
                    val hex = input.substring(i + 1, i + 3)
                    val code = hex.toIntOrNull(16)
                    if (code != null) {
                        sb.append(code.toChar())
                        i += 3
                    } else {
                        sb.append(c)
                        i++
                    }
                }
                else -> {
                    sb.append(c)
                    i++
                }
            }
        }
        return sb.toString()
    }
}

@Serializable
data class ApprovalDraft(
    val id: String,
    val contactName: String,
    val phoneE164: String,
    val fromNumber: String? = null,
    val actionType: String = "sms",
    val draftBody: String,
    val rationale: String = "",
    val status: String = "pending",
    val assignedToUid: String? = null,
    val callSid: String? = null,
    val createdAt: String = ""
)

@Serializable
data class SpeedDialContact(
    val id: String,
    val label: String,
    val subtitle: String,
    val phoneE164: String,
    val isPinnedJob: Boolean = false
)

@Serializable
data class InboxItem(
    val id: String,
    val type: String, // "call", "sms", "honey"
    val contactName: String,
    val phoneE164: String,
    val summary: String,
    val timestampLabel: String,
    val direction: String = "inbound",
    val handledByHoney: Boolean = false,
    val driveFolderUrl: String? = null,
    val durationSec: Int? = null
)

data class CoPilotHint(
    val id: String,
    val category: String, // e.g., "Utah UPPA", "Pre-1972 Slat Board", "Pricing", "Duration FLEX"
    val title: String,
    val guidance: String,
    val timestampMs: Long = System.currentTimeMillis()
)

data class CallerDossier(
    val name: String,
    val phoneE164: String,
    val driveFolderUrl: String? = null,
    val discHint: String? = null,
    val propertyAddress: String? = null,
    val pastCallCount: Int = 0,
    val stormNotes: String? = null
)

enum class CallAudioRoute {
    EARPIECE,
    SPEAKER,
    BLUETOOTH
}

enum class ActiveCallPhase {
    RINGING_INCOMING,
    DIALING_OUTBOUND,
    CONNECTING,
    ACTIVE,
    RECONNECTING,
    FAILOVER_CELL_BRIDGE,
    DISCONNECTED
}

data class ActiveCallUiState(
    val callSid: String,
    val remotePhoneE164: String,
    val callerName: String,
    val localDidE164: String,
    val phase: ActiveCallPhase,
    val isMuted: Boolean = false,
    val isOnHold: Boolean = false,
    val audioRoute: CallAudioRoute = CallAudioRoute.EARPIECE,
    val isBluetoothAvailable: Boolean = false,
    val isLocalRecordingActive: Boolean = false,
    val isFailoverTriggered: Boolean = false,
    val startedAtEpochMs: Long = System.currentTimeMillis(),
    val dossier: CallerDossier? = null,
    val copilotHints: List<CoPilotHint> = emptyList(),
    val lastStatusBanner: String? = null
)

data class RhiveUserProfile(
    val uid: String,
    val email: String,
    val displayName: String,
    val role: UserRole,
    val presenceMode: PresenceMode,
    val assignedNumberIds: List<String>,
    val failoverCellE164: String?,
    val twilioIdentity: String,
    val voiceToken: String?,
    val pushCredentialConfigured: Boolean
)
