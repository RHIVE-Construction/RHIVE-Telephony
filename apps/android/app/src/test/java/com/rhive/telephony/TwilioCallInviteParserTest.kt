package com.rhive.telephony

import com.rhive.telephony.domain.FcmPushEvent
import com.rhive.telephony.domain.PresenceMode
import com.rhive.telephony.domain.TwilioCallInviteParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TwilioCallInviteParserTest {

    @Test
    fun parsesNativeTwilioVoiceCallInviteWithCustomParams() {
        val data = mapOf(
            "twi_message_type" to "twilio.voice.call",
            "twi_call_sid" to "CA1234567890abcdef1234567890abcdef",
            "twi_from" to "8019284434",
            "twi_to" to "+18398676637",
            "twi_params" to "callerName=Chad+Evenhuis&driveFolderUrl=https%3A%2F%2Fdrive.google.com%2Fdrive%2Ffolders%2Fabc123"
        )

        val event = TwilioCallInviteParser.parse(data)
        assertTrue(event is FcmPushEvent.TwilioCallInvite)
        val invite = event as FcmPushEvent.TwilioCallInvite
        assertEquals("CA1234567890abcdef1234567890abcdef", invite.callSid)
        assertEquals("+18019284434", invite.from)
        assertEquals("+18398676637", invite.to)
        assertEquals("Chad Evenhuis", invite.callerName)
        assertEquals("https://drive.google.com/drive/folders/abc123", invite.driveFolderUrl)
    }

    @Test
    fun parsesTwilioVoiceCancelPayload() {
        val event = TwilioCallInviteParser.parse(
            mapOf(
                "twi_message_type" to "twilio.voice.cancel",
                "twi_call_sid" to "CA999999"
            )
        )
        assertTrue(event is FcmPushEvent.TwilioCallCancel)
        assertEquals("CA999999", (event as FcmPushEvent.TwilioCallCancel).callSid)
    }

    @Test
    fun parsesSovereignRhiveVoipIncomingCallPayload() {
        val event = TwilioCallInviteParser.parse(
            mapOf(
                "type" to "voip_incoming_call",
                "callSid" to "CA_RHIVE_001",
                "from" to "(385) 259-8179",
                "to" to "+18014491451",
                "callerName" to "Wasatch Homeowner",
                "priority" to "high"
            )
        )
        assertTrue(event is FcmPushEvent.RhiveVoipIncomingCall)
        val incoming = event as FcmPushEvent.RhiveVoipIncomingCall
        assertEquals("CA_RHIVE_001", incoming.callSid)
        assertEquals("+13852598179", incoming.from)
        assertEquals("+18014491451", incoming.to)
        assertEquals("Wasatch Homeowner", incoming.callerName)
    }

    @Test
    fun parsesWidgetSyncPayloadsBothUpperAndLowerCase() {
        val upper = TwilioCallInviteParser.parse(
            mapOf(
                "type" to "WIDGET_SYNC",
                "reason" to "approval_created",
                "presenceMode" to "honey_shield",
                "pendingCount" to "3"
            )
        )
        assertTrue(upper is FcmPushEvent.WidgetSync)
        val syncUpper = upper as FcmPushEvent.WidgetSync
        assertEquals("approval_created", syncUpper.reason)
        assertEquals(PresenceMode.HONEY_SHIELD, syncUpper.presenceModeHint)
        assertEquals(3, syncUpper.pendingApprovalsCountHint)

        val lower = TwilioCallInviteParser.parse(
            mapOf("type" to "widget_sync", "reason" to "presence_updated")
        )
        assertTrue(lower is FcmPushEvent.WidgetSync)
        assertEquals("presence_updated", (lower as FcmPushEvent.WidgetSync).reason)
    }

    @Test
    fun handlesEmptyOrMalformedPayloadsWithoutThrowing() {
        assertTrue(TwilioCallInviteParser.parse(emptyMap()) is FcmPushEvent.Unknown)
        assertTrue(
            TwilioCallInviteParser.parse(mapOf("twi_message_type" to "twilio.voice.call")) is FcmPushEvent.Unknown
        )
        assertTrue(
            TwilioCallInviteParser.parse(mapOf("type" to "unrecognized_event")) is FcmPushEvent.Unknown
        )
    }
}
