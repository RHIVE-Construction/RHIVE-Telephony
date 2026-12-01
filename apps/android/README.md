# RHIVE Sovereign Telephony OS — Native Pixel Android App (`apps/android/`)

Production-grade native Android VoIP app & **3-Widget Jetpack Glance Suite** tuned specifically for **Google Pixel 8 Pro & Pixel 11 Pro** (Android 14 / 15 / 16, `minSdk = 28`, `targetSdk = 35`, `compileSdk = 35`).

---

## Architecture & Zero-Tax Highlights

| Layer | Implementation | Sovereign Benefit |
| :--- | :--- | :--- |
| **Native Telecom / VoIP** | `RhiveVoiceConnectionService` (`BIND_TELECOM_CONNECTION_SERVICE`, `foregroundServiceType="phoneCall"`) + `RhiveVoiceConnection` (`CAPABILITY_SELF_MANAGED`) + Twilio Voice Android SDK | Rings natively on locked Pixel 8 Pro / 11 Pro screens, routes cleanly to truck Bluetooth & Android Auto, and complies with Android 14/15/16 FGS rules. |
| **High-Priority FCM Wakeup** | `RhiveFirebaseMessagingService` handling Twilio `CallInvite` -> `TelecomManager.addNewIncomingCall()` AND `WIDGET_SYNC` -> `WidgetSyncWorker` -> `updateAll()` | Instant Doze wakeup + real-time Glance widget refresh without polling battery drain. |
| **Zero-Tax Local Recording** | `ZeroTaxLocalAudioRecorder` (`AudioRecord` 16kHz PCM -> RIFF/WAV -> `POST /api/v2/recordings/upload` -> Google Drive) + `RecordingUploadWorker` retry | **$0.0000/min** Twilio recording fee & **$0.0000/mo** Twilio storage fee. |
| **Zero-Tax Live Co-Pilot** | `CoPilotWebSocketClient` streaming directly from Pixel to `/ws/copilot` | **$0.0000/min** Twilio Media Stream fee; live Google Drive dossier + silent roofing objection hints. |
| **3-Tab Elon Minimalist UI** | `CallsInboxScreen`, `DialerHoneyScreen`, `ApprovalsSettingsScreen` + full-screen `ActiveCallScreen` | Material 3 Dark Pixel Theme (`#09090B` Obsidian, `#EC028B` RHIVE Magenta, `#10B981` Emerald). |
| **3-Widget Pixel Glance Suite** | `HoneyShieldWidget` (2x1/4x1), `HotLeadsApprovalsWidget` (4x2), `QuickCallDispatchWidget` (4x1) backed by Jetpack DataStore (`WidgetStateStore`, zero bitmaps) | 1-tap `Ring Me -> On Roof -> DND`, 1-tap `Approve` & `Call` on top 3 hot leads, 1-tap speed dials + `Dispatch Honey`. |
| **Fail-Closed Auth & 3-Tier RBAC** | Firebase Auth + Android Credential Manager Google Sign-In (`@rhiveconstruction.com` + Admin-invited personal emails) -> `/api/v2/me` | Strictly enforces `owner_admin`, `office_dispatcher`, `field_rep`; throws `RhiveAuthException` on 401/403 with zero mock fallback. |

---

## 1. Prerequisites (Local Build Machine)

1. **JDK 17** (Eclipse Temurin / Android Studio JBR):
   ```powershell
   winget install EclipseAdoptium.Temurin.17.JDK
   ```
2. **Android SDK Platform 35 & Build Tools 35.0.0**:
   - Install Android Studio (or Android Command-Line Tools) and set `ANDROID_HOME`:
     ```powershell
     $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
     sdkmanager "platforms;android-35" "build-tools;35.0.0" "platform-tools"
     ```
3. **Firebase Android App Config**:
   - In Firebase Console (`rhive-quantum-quoter`), register Android app `com.rhive.telephony` (and `com.rhive.telephony.debug` for debug builds).
   - Download `google-services.json` and place it at:
     `apps/android/app/google-services.json` (git-ignored automatically).
4. **Configure `gradle.properties` (or `~/.gradle/gradle.properties`)**:
   ```properties
   RHIVE_GOOGLE_WEB_CLIENT_ID=<your-firebase-web-oauth-client-id>.apps.googleusercontent.com
   RHIVE_TWILIO_ANDROID_PUSH_CREDENTIAL_SID=CRxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
   ```

---

## 2. Twilio FCM HTTP v1 Push Credential Setup (`CR...`)

Twilio Voice Android SDK requires a **Twilio Push Credential (FCM HTTP v1)** linked to Firebase project `rhive-quantum-quoter` so incoming calls wake locked Pixel 8 Pro / Pixel 11 Pro devices instantly:

1. **Generate Firebase Service Account JSON**:
   - Firebase Console -> Project `rhive-quantum-quoter` -> **Project Settings -> Service accounts -> Generate new private key**.
2. **Create Twilio FCM Push Credential (HTTP v1)**:
   - Twilio Console -> **Voice -> Manage -> Push Credentials -> Create new Push Credential**.
   - Type: **FCM (Firebase Cloud Messaging) — HTTP v1**.
   - Friendly Name: `RHIVE-Pixel-FCM-Prod`.
   - Paste the Firebase Service Account JSON (private key, client_email, project_id `rhive-quantum-quoter`).
   - Copy the generated Credential SID: **`CRxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`**.
3. **Bind to Cloud Run & Android Build**:
   - Set Cloud Run environment variable:
     ```powershell
     gcloud run services update rhive-voice-live-bridge `
       --region us-central1 `
       --project rhive-quantum-quoter `
       --update-env-vars "TWILIO_ANDROID_PUSH_CREDENTIAL_SID=CRxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
     ```
   - `/api/v2/me` automatically embeds `push_credential_sid` in the returned `voiceToken` JWT so `Voice.register(voiceToken, Voice.RegistrationChannel.FCM, fcmToken, ...)` activates VoIP wakeups immediately.

---

## 3. Build & Run Unit Tests

From `apps/android/`:

```powershell
# Generate Gradle wrapper jar once if not bootstrapped yet:
gradle wrapper --gradle-version 8.11.1

# Run all JVM unit tests (Presence, RBAC, E.164, Twilio CallInvite, DTOs, WAV Header):
.\gradlew.bat :app:testDebugUnitTest

# Build debug APK for Pixel sideloading:
.\gradlew.bat :app:assembleDebug
```

Output APK path:
`apps/android/app/build/outputs/apk/debug/app-debug.apk`

Static offline integrity & manifest audit (requires only Node.js — runs even without JDK/Android SDK):
```powershell
node apps/android/scripts/verify_android_project.mjs
```

---

## 4. Pixel 8 Pro & Pixel 11 Pro ADB Sideload Instructions

### Option A: USB-C ADB Sideload
1. On Pixel 8 Pro / Pixel 11 Pro: **Settings -> About phone -> tap Build number 7 times** to unlock Developer Options.
2. **Settings -> System -> Developer options -> enable USB debugging**.
3. Connect via USB-C and authorize the workstation prompt on the Pixel screen.
4. Install APK and grant initial VoIP permissions:
   ```powershell
   adb devices
   adb install -r apps/android/app/build/outputs/apk/debug/app-debug.apk

   # Optional: pre-grant runtime permissions for instant roof testing
   adb shell pm grant com.rhive.telephony.debug android.permission.RECORD_AUDIO
   adb shell pm grant com.rhive.telephony.debug android.permission.POST_NOTIFICATIONS
   adb shell pm grant com.rhive.telephony.debug android.permission.BLUETOOTH_CONNECT
   ```

### Option B: Wireless Debugging (No Cable Needed)
1. Pixel: **Settings -> System -> Developer options -> Wireless debugging -> Pair device with pairing code**.
2. Pair and deploy over Wi-Fi:
   ```powershell
   adb pair <pixel-ip>:<pairing-port>
   adb connect <pixel-ip>:<debug-port>
   adb install -r apps/android/app/build/outputs/apk/debug/app-debug.apk
   ```

### Post-Install Pixel 8 Pro / Pixel 11 Pro Checklist (60 Seconds)
1. **Sign In**: Open **RHIVE Phone** -> tap **Sign In with Google** (`@rhiveconstruction.com` or Admin-invited email).
2. **Enable Full-Screen Incoming Call Permission (Android 14/15/16)**:
   - **Settings -> Apps -> RHIVE Phone -> Notifications -> Allow full-screen intents** (ON).
3. **Disable Battery Optimization (Doze VoIP Protection)**:
   - **Settings -> Apps -> RHIVE Phone -> App battery usage -> Allow background usage -> Unrestricted**.
4. **Pin the 3-Widget Elon Minimalist Glance Suite**:
   - Long-press Pixel Home Screen -> **Widgets -> RHIVE Phone**:
     1. **RHIVE Honey Shield** (2x1 or 4x1) — 1-tap `Ring Me` / `On Roof` / `DND`.
     2. **RHIVE Hot Leads & Approvals** (4x2) — Real-time FCM top 3 drafts with 1-tap `Approve` & `Call`.
     3. **RHIVE Quick Call & Honey** (4x1) — 1-tap speed dials + `Dispatch Honey`.
