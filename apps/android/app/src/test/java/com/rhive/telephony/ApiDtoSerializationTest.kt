package com.rhive.telephony

import com.rhive.telephony.data.ApprovalsListResponseDto
import com.rhive.telephony.data.HoneyOutboundRequestDto
import com.rhive.telephony.data.MeResponseDto
import com.rhive.telephony.data.PresenceUpdateRequestDto
import com.rhive.telephony.data.RegisterDeviceRequestDto
import com.rhive.telephony.domain.PresenceMode
import com.rhive.telephony.domain.UserRole
import com.rhive.telephony.telecom.WavHeaderBuilder
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

class ApiDtoSerializationTest {

    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = false
    }

    @Test
    fun deserializesLiveApiV2MePayloadWithVoiceTokenAndRbac() {
        val rawJson = """
            {
              "success": true,
              "profile": {
                "uid": "uid_michael_01",
                "email": "michael@rhiveconstruction.com",
                "displayName": "Michael",
                "role": "owner_admin",
                "assignedNumberIds": ["+18398676637", "+17438876637"],
                "presenceMode": "honey_shield",
                "failoverCellE164": "+18019284434",
                "twilioIdentity": "client:uid_michael_01",
                "status": "active"
              },
              "uid": "uid_michael_01",
              "role": "owner_admin",
              "presenceMode": "honey_shield",
              "voiceToken": "eyJhbGciOiJIUzI1NiJ9.mock.sig",
              "voiceTokenMeta": {
                "identity": "client:uid_michael_01",
                "appSid": "AP5cbc2ac9c93cd200821821ba09cc9198",
                "pushCredentialSid": "CR1234567890abcdef",
                "expiresInSec": 3600,
                "configured": true
              },
              "devices": [
                {
                  "deviceId": "pixel_8_pro",
                  "platform": "android",
                  "deviceLabel": "Google Pixel 8 Pro",
                  "active": true
                }
              ]
            }
        """.trimIndent()

        val dto = json.decodeFromString<MeResponseDto>(rawJson)
        val profile = dto.toDomainProfile()

        assertEquals("uid_michael_01", profile.uid)
        assertEquals("michael@rhiveconstruction.com", profile.email)
        assertEquals(UserRole.OWNER_ADMIN, profile.role)
        assertEquals(PresenceMode.HONEY_SHIELD, profile.presenceMode)
        assertEquals(listOf("+18398676637", "+17438876637"), profile.assignedNumberIds)
        assertEquals("+18019284434", profile.failoverCellE164)
        assertEquals("eyJhbGciOiJIUzI1NiJ9.mock.sig", profile.voiceToken)
        assertTrue(profile.pushCredentialConfigured)
    }

    @Test
    fun deserializesApiV2ApprovalsQueueAndMapsToDomain() {
        val rawJson = """
            {
              "success": true,
              "scope": "all",
              "count": 1,
              "approvals": [
                {
                  "id": "appr_17330001_ab12",
                  "actionType": "sms",
                  "status": "pending",
                  "to": "8015551234",
                  "fromNumber": "+18398676637",
                  "contactName": "John Doe",
                  "draftBody": "Hi John, here is your Owens Corning Duration FLEX estimate link.",
                  "rationale": "Post-call follow-up from Honey AI",
                  "assignedToUid": "uid_michael_01",
                  "createdAt": "2026-12-01T14:00:00Z"
                }
              ]
            }
        """.trimIndent()

        val response = json.decodeFromString<ApprovalsListResponseDto>(rawJson)
        assertEquals(1, response.count)
        val draft = response.approvals.first().toDomain()
        assertEquals("appr_17330001_ab12", draft.id)
        assertEquals("+18015551234", draft.phoneE164)
        assertEquals("John Doe", draft.contactName)
        assertEquals("sms", draft.actionType)
    }

    @Test
    fun serializesPresenceDeviceAndHoneyOutboundRequestsCleanly() {
        val presenceStr = json.encodeToString(PresenceUpdateRequestDto("honey_shield"))
        assertTrue(presenceStr.contains("\"presenceMode\":\"honey_shield\""))

        val deviceStr = json.encodeToString(
            RegisterDeviceRequestDto(
                fcmToken = "fcm_token_sample",
                platform = "android",
                deviceLabel = "Google Pixel 11 Pro"
            )
        )
        assertTrue(deviceStr.contains("\"platform\":\"android\""))
        assertTrue(deviceStr.contains("\"fcmToken\":\"fcm_token_sample\""))

        val honeyStr = json.encodeToString(
            HoneyOutboundRequestDto(
                to = "+18014491451",
                callerName = "Jane Homeowner",
                scenario = "roof_intake",
                fromNumber = "+18398676637"
            )
        )
        assertTrue(honeyStr.contains("\"to\":\"+18014491451\""))
        assertTrue(honeyStr.contains("\"scenario\":\"roof_intake\""))
    }

    @Test
    fun buildsValid44ByteRiffWaveHeaderForZeroTaxLocalRecording() {
        val pcmBytes = 32000L // 1 second of 16kHz 16-bit mono PCM
        val header = WavHeaderBuilder.buildHeader(pcmBytes, sampleRateHz = 16000, channels = 1, bitsPerSample = 16)
        assertEquals(44, header.size)
        assertEquals("RIFF", String(header.copyOfRange(0, 4), Charsets.US_ASCII))
        assertEquals("WAVE", String(header.copyOfRange(8, 12), Charsets.US_ASCII))
        assertEquals("fmt ", String(header.copyOfRange(12, 16), Charsets.US_ASCII))
        assertEquals("data", String(header.copyOfRange(36, 40), Charsets.US_ASCII))

        val bb = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(36 + 32000, bb.getInt(4))
        assertEquals(16000, bb.getInt(24))
        assertEquals(32000, bb.getInt(40))
    }
}
