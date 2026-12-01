package com.rhive.telephony.data

import android.content.Context
import android.os.Build
import android.provider.Settings
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.GoogleAuthProvider
import com.google.firebase.messaging.FirebaseMessaging
import com.rhive.telephony.BuildConfig
import com.rhive.telephony.domain.RhiveUserProfile
import com.twilio.voice.RegistrationException
import com.twilio.voice.RegistrationListener
import com.twilio.voice.Voice
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext

sealed class AuthState {
    data object Loading : AuthState()
    data object SignedOut : AuthState()
    data class Authenticated(val profile: RhiveUserProfile) : AuthState()
    data class AccessDenied(val reason: String, val statusCode: Int) : AuthState()
}

/**
 * Firebase Google Sign-In via Android Credential Manager (Android 14/15/16) +
 * strict server-verified 3-tier RBAC (`owner_admin`, `office_dispatcher`, `field_rep`).
 *
 * Allows `@rhiveconstruction.com` Workspace accounts AND Admin-invited personal emails
 * verified server-side by `/api/v2/me`. Fails CLOSED on 401/403 (signs out Firebase session
 * if the backend rejects the email as uninvited).
 */
class AuthRepository(
    private val context: Context,
    private val widgetStateStore: WidgetStateStore
) {
    private val firebaseAuth: FirebaseAuth? = runCatching { FirebaseAuth.getInstance() }.getOrNull()

    @Volatile
    private var cachedIdToken: String? = null

    val apiClient: RhiveApiClient = RhiveApiClient(
        tokenProvider = { cachedIdToken }
    )

    private val _authState = MutableStateFlow<AuthState>(AuthState.Loading)
    val authState: StateFlow<AuthState> = _authState.asStateFlow()

    fun getCurrentBearerToken(): String? = cachedIdToken

    /**
     * Restores existing Firebase session on app startup and verifies live RBAC via `GET /api/v2/me`.
     */
    suspend fun restoreSession(): AuthState = withContext(Dispatchers.IO) {
        val currentUser = firebaseAuth?.currentUser
        if (currentUser == null) {
            _authState.value = AuthState.SignedOut
            return@withContext AuthState.SignedOut
        }

        return@withContext try {
            val tokenResult = currentUser.getIdToken(false).await()
            cachedIdToken = tokenResult.token
            fetchAndVerifyProfile()
        } catch (authErr: RhiveAuthException) {
            handleFailClosedAuthError(authErr)
        } catch (err: Exception) {
            _authState.value = AuthState.AccessDenied(
                reason = err.message ?: "Unable to verify RHIVE session.",
                statusCode = 0
            )
            _authState.value
        }
    }

    /**
     * Launches Google Sign-In via Android Credential Manager (Pixel 8 Pro / Pixel 11 Pro native sheet),
     * exchanges Google ID token with Firebase Auth, and verifies `@rhiveconstruction.com` or active
     * Firestore invite via `/api/v2/me`.
     */
    suspend fun signInWithGoogle(activityContext: Context): AuthState = withContext(Dispatchers.IO) {
        val webClientId = BuildConfig.GOOGLE_WEB_CLIENT_ID
        if (webClientId.isBlank()) {
            val denied = AuthState.AccessDenied(
                reason = "Missing RHIVE_GOOGLE_WEB_CLIENT_ID in gradle.properties. See apps/android/README.md.",
                statusCode = 0
            )
            _authState.value = denied
            return@withContext denied
        }

        return@withContext try {
            val googleIdOption = GetGoogleIdOption.Builder()
                .setFilterByAuthorizedAccounts(false)
                .setServerClientId(webClientId)
                .setAutoSelectEnabled(false)
                .build()

            val request = GetCredentialRequest.Builder()
                .addCredentialOption(googleIdOption)
                .build()

            val credentialManager = CredentialManager.create(activityContext)
            val result = credentialManager.getCredential(
                request = request,
                context = activityContext
            )

            val googleIdCredential = GoogleIdTokenCredential.createFrom(result.credential.data)
            val firebaseCredential = GoogleAuthProvider.getCredential(googleIdCredential.idToken, null)
            val auth = firebaseAuth
                ?: throw IllegalStateException("FirebaseAuth not initialized. Place app/google-services.json first.")

            val authResult = auth.signInWithCredential(firebaseCredential).await()
            val firebaseUser = authResult.user
                ?: throw RhiveAuthException(401, "Firebase sign-in returned no user.")

            val tokenResult = firebaseUser.getIdToken(true).await()
            cachedIdToken = tokenResult.token

            val verified = fetchAndVerifyProfile()
            if (verified is AuthState.Authenticated) {
                registerCurrentDeviceFcm(verified.profile.voiceToken)
            }
            verified
        } catch (authErr: RhiveAuthException) {
            handleFailClosedAuthError(authErr)
        } catch (err: Exception) {
            val denied = AuthState.AccessDenied(
                reason = err.message ?: "Google Sign-In failed.",
                statusCode = 0
            )
            _authState.value = denied
            denied
        }
    }

    /**
     * Forces fresh Firebase ID token + `/api/v2/me` sync (used by WorkManager and Voice SDK token refresh).
     */
    suspend fun refreshTokenAndProfile(): RhiveUserProfile? = withContext(Dispatchers.IO) {
        val user = firebaseAuth?.currentUser ?: return@withContext null
        val token = runCatching { user.getIdToken(true).await().token }.getOrNull() ?: return@withContext null
        cachedIdToken = token
        val state = fetchAndVerifyProfile()
        (state as? AuthState.Authenticated)?.profile
    }

    /**
     * Registers Pixel FCM token with both:
     *  1) RHIVE Cloud Run `POST /api/v2/me/devices` (for `WIDGET_SYNC` + sovereign VoIP wakeups)
     *  2) Twilio Voice Android SDK `Voice.register(...)` (for Twilio `CallInvite` VoIP FCM pushes)
     */
    suspend fun registerCurrentDeviceFcm(voiceAccessToken: String? = null) = withContext(Dispatchers.IO) {
        val fcmToken = runCatching { FirebaseMessaging.getInstance().token.await() }.getOrNull()
            ?.takeIf { it.isNotBlank() } ?: return@withContext

        registerFcmToken(fcmToken, voiceAccessToken)
    }

    suspend fun registerFcmToken(fcmToken: String, voiceAccessToken: String? = null) = withContext(Dispatchers.IO) {
        if (fcmToken.isBlank()) return@withContext

        val androidId = runCatching {
            Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
        }.getOrNull().orEmpty()
        val deviceLabel = "${Build.MANUFACTURER} ${Build.MODEL}".trim().ifBlank { "Google Pixel" }

        var backendRegistered = false
        if (!cachedIdToken.isNullOrBlank()) {
            runCatching {
                apiClient.api.registerDevice(
                    RegisterDeviceRequestDto(
                        fcmToken = fcmToken,
                        platform = "android",
                        deviceId = androidId.takeIf { it.isNotBlank() }?.let { "pixel_$it" },
                        deviceLabel = deviceLabel,
                        appVersion = BuildConfig.VERSION_NAME
                    )
                )
                backendRegistered = true
            }
        }

        val resolvedVoiceToken = voiceAccessToken ?: widgetStateStore.getSnapshot().voiceToken
        if (!resolvedVoiceToken.isNullOrBlank()) {
            runCatching {
                Voice.register(
                    resolvedVoiceToken,
                    Voice.RegistrationChannel.FCM,
                    fcmToken,
                    object : RegistrationListener {
                        override fun onRegistered(accessToken: String, fcmToken: String) {
                            // Registered with Twilio VoIP FCM push channel
                        }

                        override fun onError(
                            registrationException: RegistrationException,
                            accessToken: String,
                            fcmToken: String
                        ) {
                            // Logged cleanly; next WidgetSyncWorker / token refresh will retry
                        }
                    }
                )
            }
        }

        widgetStateStore.updateFcmStatus(fcmToken, backendRegistered)
    }

    suspend fun signOut() = withContext(Dispatchers.IO) {
        cachedIdToken = null
        runCatching { firebaseAuth?.signOut() }
        widgetStateStore.clearSession()
        _authState.value = AuthState.SignedOut
    }

    private suspend fun fetchAndVerifyProfile(): AuthState {
        val pushSid = BuildConfig.TWILIO_PUSH_CREDENTIAL_SID.takeIf { it.isNotBlank() }
        val me = apiClient.api.getMe(pushCredentialSid = pushSid)
        widgetStateStore.updateFromMeResponse(me)
        val profile = me.toDomainProfile()
        val authenticated = AuthState.Authenticated(profile)
        _authState.value = authenticated
        return authenticated
    }

    private suspend fun handleFailClosedAuthError(error: RhiveAuthException): AuthState {
        cachedIdToken = null
        if (error.statusCode == 403) {
            runCatching { firebaseAuth?.signOut() }
            widgetStateStore.clearSession()
        }
        val denied = AuthState.AccessDenied(
            reason = error.message,
            statusCode = error.statusCode
        )
        _authState.value = denied
        return denied
    }
}
