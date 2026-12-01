package com.rhive.telephony

import com.rhive.telephony.data.CoPilotFrameParser
import com.rhive.telephony.data.CoPilotServerEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CoPilotFrameParserTest {

    @Test
    fun parsesExactCopilotStreamBridgeCallerDossierPayloadAndMapsFields() {
        val frame = """
            {
              "event": "caller_dossier",
              "callSid": "CA_LIVE_01",
              "dossier": {
                "name": "Chad Evenhuis",
                "phone": "+18015551234",
                "driveFolderUrl": "https://drive.google.com/drive/folders/chad123",
                "pastCallsCount": 4,
                "discProfile": "C",
                "discHint": "C (Analytical): Lead with Owens Corning SureNail specs.",
                "wasatchFrontAddress": "1420 E Draper Pkwy, Draper, UT",
                "stormNotes": "May hail swath 1.25in"
              }
            }
        """.trimIndent()

        val parsed = CoPilotFrameParser.parseFrame(frame, fallbackPhone = "+18015551234")
        assertTrue(parsed is CoPilotServerEvent.Dossier)
        val dossier = (parsed as CoPilotServerEvent.Dossier).dossier
        assertEquals("Chad Evenhuis", dossier.name)
        assertEquals("+18015551234", dossier.phoneE164)
        assertEquals("https://drive.google.com/drive/folders/chad123", dossier.driveFolderUrl)
        assertEquals("C (Analytical): Lead with Owens Corning SureNail specs.", dossier.discHint)
        assertEquals("1420 E Draper Pkwy, Draper, UT", dossier.propertyAddress)
        assertEquals(4, dossier.pastCallCount)
        assertEquals("May hail swath 1.25in", dossier.stormNotes)
    }

    @Test
    fun mapsJsonNullFieldsToKotlinNullNeverLiteralNullString() {
        val frame = """
            {
              "event": "caller_dossier",
              "dossier": {
                "name": "Unknown Caller",
                "phone": "+18015559999",
                "driveFolderUrl": null,
                "discProfile": null,
                "discHint": null,
                "wasatchFrontAddress": null,
                "pastCallsCount": 0,
                "stormNotes": null
              }
            }
        """.trimIndent()

        val parsed = CoPilotFrameParser.parseFrame(frame, fallbackPhone = "+18015559999")
        assertTrue(parsed is CoPilotServerEvent.Dossier)
        val dossier = (parsed as CoPilotServerEvent.Dossier).dossier
        assertNull(dossier.driveFolderUrl)
        assertNull(dossier.discHint)
        assertNull(dossier.propertyAddress)
        assertNull(dossier.stormNotes)
        assertEquals(0, dossier.pastCallCount)
    }

    @Test
    fun parsesExactCopilotStreamBridgeHintWithScriptAndCoachingBullets() {
        val scriptFrame = """
            {
              "event": "copilot_hint",
              "callSid": "CA_LIVE_01",
              "hint": {
                "id": "hint_uppa_1",
                "category": "insurance_uppa",
                "title": "Utah UPPA Compliance",
                "script": "Under Utah UPPA guidelines, we provide an objective scope-of-work report.",
                "coachingBullets": [
                  "RHIVE cannot negotiate claims or waive deductibles.",
                  "Offer an objective scope-of-work report."
                ],
                "severity": "critical",
                "triggeredAt": "2026-12-01T14:20:00Z"
              }
            }
        """.trimIndent()

        val parsedScript = CoPilotFrameParser.parseFrame(scriptFrame, fallbackPhone = "+18015551234")
        assertTrue(parsedScript is CoPilotServerEvent.Hint)
        val hint1 = (parsedScript as CoPilotServerEvent.Hint).hint
        assertEquals("hint_uppa_1", hint1.id)
        assertEquals("insurance_uppa", hint1.category)
        assertEquals("Utah UPPA Compliance", hint1.title)
        assertEquals(
            "Under Utah UPPA guidelines, we provide an objective scope-of-work report.",
            hint1.guidance
        )

        val bulletsOnlyFrame = """
            {
              "event": "copilot_hint",
              "hint": {
                "id": "hint_slat_2",
                "category": "pre1972_slat_board",
                "title": "Pre-1972 Slat Board",
                "script": null,
                "coachingBullets": [
                  "NEVER speak per-sheet dollar amounts aloud.",
                  "Document under unforeseen expenses in the written agreement."
                ]
              }
            }
        """.trimIndent()

        val parsedBullets = CoPilotFrameParser.parseFrame(bulletsOnlyFrame, fallbackPhone = "+18015551234")
        assertTrue(parsedBullets is CoPilotServerEvent.Hint)
        val hint2 = (parsedBullets as CoPilotServerEvent.Hint).hint
        assertEquals(
            "NEVER speak per-sheet dollar amounts aloud. • Document under unforeseen expenses in the written agreement.",
            hint2.guidance
        )
    }

    @Test
    fun mediaFrameIncludesPcm16kMimeTypeForBridgeStt() {
        val mediaJson = CoPilotFrameParser.buildMediaFrameJson(base64Payload = "AAAA", track = "rep")
        assertTrue(mediaJson.contains("\"event\":\"media\""))
        assertTrue(mediaJson.contains("\"track\":\"rep\""))
        assertTrue(mediaJson.contains("\"mimeType\":\"audio/pcm;rate=16000\""))
        assertTrue(mediaJson.contains("\"sampleRate\":16000"))
    }
}
