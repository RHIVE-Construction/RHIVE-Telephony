package com.rhive.telephony.data

import com.rhive.telephony.BuildConfig
import kotlinx.serialization.json.Json
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.Response
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.PATCH
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * Retrofit contract for RHIVE Sovereign Telephony OS Cloud Run `/api/v2/` endpoints.
 * Aligned strictly with Wave 1 backend routers (`usersRoutes.js`, `approvalsRoutes.js`,
 * `zeroTaxRecorder.js`) and `server.js` outbound Honey launcher.
 */
interface RhiveTelephonyApi {

    @GET("api/v2/me")
    suspend fun getMe(
        @Query("pushCredentialSid") pushCredentialSid: String? = null
    ): MeResponseDto

    @PATCH("api/v2/me/presence")
    suspend fun updatePresence(
        @Body body: PresenceUpdateRequestDto
    ): PresenceUpdateResponseDto

    @POST("api/v2/me/devices")
    suspend fun registerDevice(
        @Body body: RegisterDeviceRequestDto
    ): RegisterDeviceResponseDto

    @GET("api/v2/approvals")
    suspend fun getApprovals(
        @Query("status") status: String? = "pending",
        @Query("limit") limit: Int = 25
    ): ApprovalsListResponseDto

    @POST("api/v2/approvals/{id}/approve")
    suspend fun approveDraft(
        @Path("id") id: String,
        @Body body: ApproveDraftRequestDto = ApproveDraftRequestDto()
    ): ApproveDraftResponseDto

    @POST("api/v2/approvals/{id}/dismiss")
    suspend fun dismissDraft(
        @Path("id") id: String,
        @Body body: DismissDraftRequestDto = DismissDraftRequestDto()
    ): DismissDraftResponseDto

    /**
     * Zero-Tax Client-Side Local Audio Recording Upload ($0.0000/min Twilio recording cost).
     * Streams raw `audio/wav` directly to Cloud Run -> Google Drive TWILIO_DRIVE_FOLDER_ID.
     */
    @POST("api/v2/recordings/upload")
    suspend fun uploadRecordingRaw(
        @Header("X-Call-Sid") callSid: String,
        @Header("X-Caller-Phone") callerPhone: String,
        @Header("X-Duration-Sec") durationSec: Int,
        @Header("X-Recording-Source") recordingSource: String = "android_pixel",
        @Body audioBody: RequestBody
    ): RecordingUploadResponseDto

    @POST("api/v2/recordings/upload")
    suspend fun uploadRecordingJson(
        @Body body: RecordingUploadJsonRequestDto
    ): RecordingUploadResponseDto

    @POST("api/v2/telephony/honey-call/outbound")
    suspend fun dispatchHoneyOutbound(
        @Body body: HoneyOutboundRequestDto
    ): HoneyOutboundResponseDto

    @POST("api/v2/calls/{callSid}/handoff-honey")
    suspend fun handoffActiveCallToHoney(
        @Path("callSid") callSid: String
    ): CallHandoffHoneyResponseDto

    @GET("api/mobile/calls")
    suspend fun getRecentCalls(
        @Query("limit") limit: Int = 30
    ): CallsFeedResponseDto
}

/**
 * Factory and helper wrapper around [RhiveTelephonyApi].
 * Enforces Firebase Bearer ID tokens and fail-closed [RhiveAuthException] on 401/403.
 */
class RhiveApiClient(
    private val tokenProvider: () -> String?,
    baseUrl: String = BuildConfig.API_BASE_URL
) {
    val json: Json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = false
        isLenient = true
    }

    private val authAndFailClosedInterceptor = Interceptor { chain ->
        val original = chain.request()
        val token = tokenProvider()
        val requestBuilder = original.newBuilder()
            .header("Accept", "application/json")
            .header("X-Client-Platform", "android_pixel")

        if (!token.isNullOrBlank()) {
            requestBuilder.header("Authorization", "Bearer $token")
        }

        val response: Response = chain.proceed(requestBuilder.build())
        if (response.code == 401 || response.code == 403) {
            val rawError = response.peekBody(4096).string()
            val parsed = runCatching { json.decodeFromString<ApiErrorDto>(rawError) }.getOrNull()
            val msg = parsed?.error?.ifBlank { null }
                ?: "Access denied (HTTP ${response.code}). Contact RHIVE Admin for invite."
            response.close()
            throw RhiveAuthException(
                statusCode = response.code,
                message = msg,
                errorCode = parsed?.code
            )
        }
        response
    }

    val okHttpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .addInterceptor(authAndFailClosedInterceptor)
        .apply {
            if (BuildConfig.DEBUG) {
                addInterceptor(
                    HttpLoggingInterceptor().apply {
                        level = HttpLoggingInterceptor.Level.BASIC
                    }
                )
            }
        }
        .build()

    val api: RhiveTelephonyApi = Retrofit.Builder()
        .baseUrl(if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/")
        .client(okHttpClient)
        .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
        .build()
        .create(RhiveTelephonyApi::class.java)

    suspend fun uploadWavRecording(
        callSid: String,
        callerPhone: String,
        durationSec: Int,
        wavFile: File
    ): RecordingUploadResponseDto {
        val body = wavFile.asRequestBody("audio/wav".toMediaType())
        return api.uploadRecordingRaw(
            callSid = callSid,
            callerPhone = callerPhone,
            durationSec = durationSec.coerceAtLeast(1),
            recordingSource = "android_pixel",
            audioBody = body
        )
    }
}
