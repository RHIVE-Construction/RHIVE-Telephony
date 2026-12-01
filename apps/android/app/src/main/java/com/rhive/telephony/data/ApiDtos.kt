package com.rhive.telephony.data

import com.rhive.telephony.domain.ApprovalDraft
import com.rhive.telephony.domain.PhoneNumberUtils
import com.rhive.telephony.domain.PresenceMode
import com.rhive.telephony.domain.RhiveUserProfile
import com.rhive.telephony.domain.UserRole
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/**
 * Fail-closed authentication/authorization exception thrown on HTTP 401 or 403.
 * Callers MUST NOT fall back to mock or elevated roles when this is thrown.
 */
class RhiveAuthException(
    val statusCode: Int,
    override val message: String,
    val errorCode: String? = null
) : Exception(message)

@Serializable
data class ApiErrorDto(
    val success: Boolean = false,
    val error: String = "Request failed",
    val code: String? = null
)

@Serializable
data class MeResponseDto(
    val success: Boolean = true,
    val profile: UserProfileDto? = null,
    val uid: String = "",
    val email: String = "",
    val displayName: String = "",
    val role: String = "field_rep",
    val assignedNumberIds: List<String> = emptyList(),
    val presenceMode: String = "ring_me",
    val twilioIdentity: String = "",
    val voiceToken: String? = null,
    val twilioToken: String? = null,
    val voiceTokenMeta: VoiceTokenMetaDto? = null,
    val devices: List<RegisteredDeviceDto> = emptyList()
) {
    fun toDomainProfile(): RhiveUserProfile {
        val resolvedUid = profile?.uid?.ifBlank { uid } ?: uid
        val resolvedEmail = profile?.email?.ifBlank { email } ?: email
        val resolvedName = profile?.displayName?.ifBlank { displayName }
            ?: displayName.ifBlank { resolvedEmail.substringBefore("@") }
        val resolvedRole = UserRole.fromApiValue(profile?.role ?: role)
        val resolvedPresence = PresenceMode.fromApiValue(profile?.presenceMode ?: presenceMode)
        val resolvedNumbers = profile?.assignedNumberIds?.ifEmpty { assignedNumberIds } ?: assignedNumberIds
        val resolvedIdentity = profile?.twilioIdentity?.ifBlank { twilioIdentity }
            ?: twilioIdentity.ifBlank { "client:$resolvedUid" }
        val resolvedToken = voiceToken?.takeIf { it.isNotBlank() } ?: twilioToken?.takeIf { it.isNotBlank() }

        return RhiveUserProfile(
            uid = resolvedUid,
            email = resolvedEmail,
            displayName = resolvedName,
            role = resolvedRole,
            presenceMode = resolvedPresence,
            assignedNumberIds = resolvedNumbers,
            failoverCellE164 = profile?.failoverCellE164,
            twilioIdentity = resolvedIdentity,
            voiceToken = resolvedToken,
            pushCredentialConfigured = !voiceTokenMeta?.pushCredentialSid.isNullOrBlank()
        )
    }
}

@Serializable
data class UserProfileDto(
    val uid: String = "",
    val email: String = "",
    val displayName: String = "",
    val photoUrl: String = "",
    val role: String = "field_rep",
    val assignedNumberIds: List<String> = emptyList(),
    val presenceMode: String = "ring_me",
    val failoverCellE164: String? = null,
    val twilioIdentity: String = "",
    val status: String = "active"
)

@Serializable
data class VoiceTokenMetaDto(
    val identity: String = "",
    val appSid: String? = null,
    val pushCredentialSid: String? = null,
    val expiresInSec: Int = 3600,
    val configured: Boolean = false
)

@Serializable
data class RegisteredDeviceDto(
    val deviceId: String = "",
    val platform: String = "android",
    val deviceLabel: String = "",
    val appVersion: String = "2.0.0",
    val active: Boolean = true
)

@Serializable
data class PresenceUpdateRequestDto(
    val presenceMode: String
)

@Serializable
data class PresenceUpdateResponseDto(
    val success: Boolean = true,
    val uid: String = "",
    val presenceMode: String = "ring_me",
    val updatedAt: String = ""
)

@Serializable
data class RegisterDeviceRequestDto(
    val fcmToken: String,
    val platform: String = "android",
    val deviceId: String? = null,
    val deviceLabel: String = "Google Pixel",
    val appVersion: String = "2.0.0"
)

@Serializable
data class RegisterDeviceResponseDto(
    val success: Boolean = true,
    val device: RegisteredDeviceDto? = null
)

@Serializable
data class ApprovalsListResponseDto(
    val success: Boolean = true,
    val scope: String = "assigned",
    val count: Int = 0,
    val approvals: List<ApprovalItemDto> = emptyList()
)

@Serializable
data class ApprovalItemDto(
    val id: String = "",
    val actionType: String = "sms",
    val status: String = "pending",
    val to: String = "",
    val fromNumber: String? = null,
    val contactName: String = "Customer",
    val callSid: String? = null,
    val draftBody: String = "",
    val rationale: String = "",
    val confidence: Double? = null,
    val assignedToUid: String? = null,
    val createdAt: String = ""
) {
    fun toDomain(): ApprovalDraft = ApprovalDraft(
        id = id,
        contactName = contactName.ifBlank { PhoneNumberUtils.formatDisplay(to) },
        phoneE164 = PhoneNumberUtils.normalizeToE164(to) ?: to,
        fromNumber = fromNumber,
        actionType = actionType,
        draftBody = draftBody,
        rationale = rationale,
        status = status,
        assignedToUid = assignedToUid,
        callSid = callSid,
        createdAt = createdAt
    )
}

@Serializable
data class ApproveDraftRequestDto(
    val draftBody: String? = null
)

@Serializable
data class ApproveDraftResponseDto(
    val success: Boolean = true,
    val approval: ApprovalItemDto? = null
)

@Serializable
data class DismissDraftRequestDto(
    val reason: String = "Dismissed from Pixel"
)

@Serializable
data class DismissDraftResponseDto(
    val success: Boolean = true,
    val approval: ApprovalItemDto? = null
)

@Serializable
data class RecordingUploadJsonRequestDto(
    val callSid: String,
    val callerPhone: String,
    val audioBase64: String,
    val mimeType: String = "audio/wav",
    val durationSec: Int? = null,
    val recordingSource: String = "android_pixel"
)

@Serializable
data class RecordingUploadResponseDto(
    val success: Boolean = true,
    val callSid: String = "",
    val recordingDriveUrl: String? = null,
    val fileId: String? = null,
    val bytes: Long? = null
)

@Serializable
data class HoneyOutboundRequestDto(
    val to: String,
    val callerName: String = "Homeowner",
    val scenario: String = "roof_intake",
    val fromNumber: String? = null
)

@Serializable
data class HoneyOutboundResponseDto(
    val success: Boolean = true,
    val callSid: String? = null,
    val status: String? = null,
    val message: String? = null
)

@Serializable
data class CallHandoffHoneyResponseDto(
    val success: Boolean = true,
    val callSid: String? = null,
    val status: String? = null
)

@Serializable
data class CallsFeedResponseDto(
    val success: Boolean = true,
    val calls: List<CallFeedItemDto> = emptyList()
)

@Serializable
data class CallFeedItemDto(
    val id: String = "",
    val callSid: String = "",
    val callerName: String = "Unknown",
    val callerPhone: String = "",
    val direction: String = "inbound",
    val summary: String = "",
    val transcript: String? = null,
    val duration: Int? = null,
    @SerialName("recordingDriveUrl")
    val recordingDriveUrl: String? = null,
    val driveFolderUrl: String? = null,
    val createdAt: String = ""
)
