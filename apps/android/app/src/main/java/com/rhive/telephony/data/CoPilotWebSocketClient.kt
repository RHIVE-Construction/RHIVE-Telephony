package com.rhive.telephony.data

import android.util.Base64
import com.rhive.telephony.BuildConfig
import com.rhive.telephony.domain.CallerDossier
import com.rhive.telephony.domain.CoPilotHint
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/**
 * Pure-Kotlin `/ws/copilot` frame parser & builder matching `src/voice/copilotStreamBridge.js`.
 * Strictly uses `contentOrNull` with `JsonNull` guards so JSON `null` values never become `"null"`.
 */
sealed class CoPilotServerEvent {
    data class Dossier(val dossier: CallerDossier) : CoPilotServerEvent()
    data class Hint(val hint: CoPilotHint) : CoPilotServerEvent()
    data object Ignored : CoPilotServerEvent()
}

object CoPilotFrameParser {
    private val json = Json { ignoreUnknownKeys = true }

    fun parseFrame(text: String, fallbackPhone: String): CoPilotServerEvent {
        val obj = runCatching { json.decodeFromString<JsonObject>(text) }.getOrNull()
            ?: return CoPilotServerEvent.Ignored
        val event = obj.optNonBlankString("event", "type") ?: return CoPilotServerEvent.Ignored

        return when (event) {
            "caller_dossier" -> {
                val dossierObj = (obj["dossier"] as? JsonObject) ?: obj
                val resolvedPhone = dossierObj.optNonBlankString("phone", "callerPhone", "phoneE164")
                    ?: fallbackPhone
                CoPilotServerEvent.Dossier(
                    CallerDossier(
                        name = dossierObj.optNonBlankString("name", "callerName") ?: resolvedPhone,
                        phoneE164 = resolvedPhone,
                        driveFolderUrl = dossierObj.optNonBlankString("driveFolderUrl", "drive_folder_url"),
                        discHint = dossierObj.optNonBlankString("discHint", "discProfile", "disc_hint"),
                        propertyAddress = dossierObj.optNonBlankString(
                            "wasatchFrontAddress",
                            "propertyAddress",
                            "address"
                        ),
                        pastCallCount = dossierObj.optInt("pastCallsCount", "pastCallCount") ?: 0,
                        stormNotes = dossierObj.optNonBlankString("stormNotes", "storm_notes")
                    )
                )
            }

            "copilot_hint" -> {
                val hintObj = (obj["hint"] as? JsonObject) ?: obj
                val guidance = hintObj.optNonBlankString("guidance", "script")
                    ?: joinBullets(hintObj["coachingBullets"])
                    ?: hintObj.optNonBlankString("message")
                    ?: return CoPilotServerEvent.Ignored

                CoPilotServerEvent.Hint(
                    CoPilotHint(
                        id = hintObj.optNonBlankString("id") ?: "hint_${System.currentTimeMillis()}",
                        category = hintObj.optNonBlankString("category") ?: "RHIVE Playbook",
                        title = hintObj.optNonBlankString("title") ?: "Co-Pilot Coaching",
                        guidance = guidance
                    )
                )
            }

            else -> CoPilotServerEvent.Ignored
        }
    }

    fun buildMediaFrameJson(base64Payload: String, track: String = "rep"): String {
        return buildJsonObject {
            put("event", "media")
            put("track", track)
            put("encoding", "pcm16")
            put("sampleRate", 16000)
            put("mimeType", "audio/pcm;rate=16000")
            put("payload", base64Payload)
        }.toString()
    }

    private fun JsonObject.optNonBlankString(vararg keys: String): String? {
        for (key in keys) {
            val primitive = (this[key] as? JsonPrimitive) ?: continue
            if (primitive is JsonNull) continue
            val value = primitive.contentOrNull?.trim()
            if (!value.isNullOrEmpty()) {
                return value
            }
        }
        return null
    }

    private fun JsonObject.optInt(vararg keys: String): Int? {
        for (key in keys) {
            val primitive = (this[key] as? JsonPrimitive) ?: continue
            if (primitive is JsonNull) continue
            val parsed = primitive.intOrNull
            if (parsed != null) return parsed
        }
        return null
    }

    private fun joinBullets(element: JsonElement?): String? {
        val arr = element as? JsonArray ?: return null
        val items = arr.mapNotNull { item ->
            val primitive = item as? JsonPrimitive ?: return@mapNotNull null
            if (primitive is JsonNull) return@mapNotNull null
            primitive.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
        }
        return items.takeIf { it.isNotEmpty() }?.joinToString(" • ")
    }
}

/**
 * Zero-Tax Client-Driven AI Co-Pilot WebSocket (`/ws/copilot`).
 * Streams lightweight rep audio chunks directly from Pixel to Cloud Run ($0.0000/min Twilio
 * Media Stream fee!) and receives real-time `caller_dossier` (Drive folder link, DISC hint)
 * and silent `copilot_hint` objection coaching cards.
 */
class CoPilotWebSocketClient(
    private val okHttpClient: OkHttpClient,
    private val tokenProvider: () -> String?,
    private val wsUrl: String = BuildConfig.COPILOT_WS_URL
) {
    @Volatile
    private var webSocket: WebSocket? = null

    fun connect(
        callSid: String,
        callerPhone: String,
        rhiveNumber: String,
        assignedUid: String,
        onDossier: (CallerDossier) -> Unit,
        onHint: (CoPilotHint) -> Unit
    ) {
        disconnect()
        val token = tokenProvider() ?: return
        val request = Request.Builder()
            .url(wsUrl)
            .header("Authorization", "Bearer $token")
            .build()

        webSocket = okHttpClient.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val startFrame = buildJsonObject {
                    put("event", "start")
                    put("callSid", callSid)
                    put("callerPhone", callerPhone)
                    put("rhiveNumber", rhiveNumber)
                    put("assignedUid", assignedUid)
                    put("mimeType", "audio/pcm;rate=16000")
                    put("client", "android_pixel")
                }
                webSocket.send(startFrame.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                when (val parsed = CoPilotFrameParser.parseFrame(text, callerPhone)) {
                    is CoPilotServerEvent.Dossier -> onDossier(parsed.dossier)
                    is CoPilotServerEvent.Hint -> onHint(parsed.hint)
                    is CoPilotServerEvent.Ignored -> Unit
                }
            }
        })
    }

    fun sendPcmAudioChunk(pcmBytes: ByteArray, track: String = "rep") {
        val socket = webSocket ?: return
        if (pcmBytes.isEmpty()) return
        val base64 = Base64.encodeToString(pcmBytes, Base64.NO_WRAP)
        socket.send(CoPilotFrameParser.buildMediaFrameJson(base64, track))
    }

    fun disconnect(callSid: String? = null) {
        val socket = webSocket
        webSocket = null
        if (socket != null) {
            if (!callSid.isNullOrBlank()) {
                val stopFrame = buildJsonObject {
                    put("event", "stop")
                    put("callSid", callSid)
                }
                runCatching { socket.send(stopFrame.toString()) }
            }
            runCatching { socket.close(1000, "Call ended") }
        }
    }
}
