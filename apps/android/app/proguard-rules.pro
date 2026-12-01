# RHIVE Sovereign Telephony OS — ProGuard / R8 Keep Rules

# Kotlinx Serialization
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** { *** Companion; }
-keepclasseswithmembers class kotlinx.serialization.json.** { kotlinx.serialization.KSerializer serializer(...); }
-keep,includedescriptorclasses class com.rhive.telephony.data.**$$serializer { *; }
-keepclassmembers class com.rhive.telephony.data.** { *** Companion; }
-keepclasseswithmembers class com.rhive.telephony.data.** { kotlinx.serialization.KSerializer serializer(...); }

# Twilio Voice Android SDK
-keep class com.twilio.voice.** { *; }
-keep class tvi.webrtc.** { *; }
-keep class com.twilio.audioswitch.** { *; }
-dontwarn tvi.webrtc.**

# Jetpack Glance ActionCallbacks
-keep class * implements androidx.glance.appwidget.action.ActionCallback {
    public <init>();
}

# Android Telecom ConnectionService & FCM
-keep class com.rhive.telephony.telecom.RhiveVoiceConnectionService { *; }
-keep class com.rhive.telephony.fcm.RhiveFirebaseMessagingService { *; }
