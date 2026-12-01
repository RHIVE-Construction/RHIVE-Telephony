package com.rhive.telephony.data

import android.util.Base64
import com.rhive.telephony.BuildConfig
import com.rhive.telephony.domain.CallerDossier
import com.rhive.telephony.domain.CoPilotHint
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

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
    private val json = Json { ignoreUnknownKeys = true }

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
                    put("client", "android_pixel")
                }
                webSocket.send(startFrame.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val obj = runCatching { json.decodeFromString<JsonObject>(text) }.getOrNull() ?: return
                val event = obj["event"]?.jsonPrimitive?.content ?: obj["type"]?.jsonPrimitive?.content ?: return
                when (event) {
                    "caller_dossier" -> {
                        val dossierObj = (obj["dossier"] as? JsonObject) ?: obj
                        onDossier(
                            CallerDossier(
                                name = dossierObj["name"]?.jsonPrimitive?.content ?: callerPhone,
                                phoneE164 = dossierObj["phone"]?.jsonPrimitive?.content ?: callerPhone,
                                driveFolderUrl = dossierObj["driveFolderUrl"]?.jsonPrimitive?.content,
                                discHint = dossierObj["discHint"]?.jsonPrimitive?.content,
                                propertyAddress = dossierObj["propertyAddress"]?.jsonPrimitive?.content,
                                pastCallCount = dossierObj["pastCallCount"]?.jsonPrimitive?.intOrNull ?: 0,
                                stormNotes = dossierObj["stormNotes"]?.jsonPrimitive?.content
                            )
                        )
                    }

                    "copilot_hint" -> {
                        val hintObj = (obj["hint"] as? JsonObject) ?: obj
                        val title = hintObj["title"]?.jsonPrimitive?.content ?: "Co-Pilot Coaching"
                        val guidance = hintObj["guidance"]?.jsonPrimitive?.content
                            ?: hintObj["message"]?.jsonPrimitive?.content
                            ?: return
                        onHint(
                            CoPilotHint(
                                id = hintObj["id"]?.jsonPrimitive?.content
                                    ?: "hint_${System.currentTimeMillis()}",
                                category = hintObj["category"]?.jsonPrimitive?.content ?: "RHIVE Playbook",
                                title = title,
                                guidance = guidance
                            )
                        )
                    }
                }
            }
        })
    }

    fun sendPcmAudioChunk(pcmBytes: ByteArray, track: String = "rep") {
        val socket = webSocket ?: return
        if (pcmBytes.isEmpty()) return
        val base64 = Base64.encodeToString(pcmBytes, Base64.NO_WRAP)
        val payload = buildJsonObject {
            put("event", "media")
            put("track", track)
            put("encoding", "pcm16")
            put("sampleRate", 16000)
            put("payload", base64)
        }
        socket.send(payload.toString())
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
