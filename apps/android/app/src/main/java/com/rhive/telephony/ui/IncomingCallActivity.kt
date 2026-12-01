package com.rhive.telephony.ui

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.filled.CallEnd
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.rhive.telephony.domain.PhoneNumberUtils
import com.rhive.telephony.telecom.ActiveCallStateBus
import com.rhive.telephony.telecom.TelecomAccountRegistrar
import com.rhive.telephony.ui.theme.RhiveColors
import com.rhive.telephony.ui.theme.RhivePixelTheme

/**
 * Full-Screen Lock-Screen Incoming VoIP Ringing UI for Google Pixel 8 Pro / Pixel 11 Pro.
 * Launched by `RhiveVoiceConnection.onShowIncomingCallUi()` via Android TelecomManager.
 */
class IncomingCallActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            )
        }

        val callerName = intent.getStringExtra(TelecomAccountRegistrar.EXTRA_CALLER_NAME) ?: "Incoming Caller"
        val fromPhone = intent.getStringExtra(TelecomAccountRegistrar.EXTRA_FROM_E164) ?: ""

        setContent {
            RhivePixelTheme {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(RhiveColors.Obsidian)
                        .padding(32.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.SpaceBetween
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Spacer(modifier = Modifier.height(36.dp))
                        Icon(
                            imageVector = Icons.Default.Shield,
                            contentDescription = null,
                            tint = RhiveColors.Magenta,
                            modifier = Modifier.size(44.dp)
                        )
                        Spacer(modifier = Modifier.height(12.dp))
                        Text(
                            text = "INCOMING RHIVE VOIP CALL",
                            style = MaterialTheme.typography.labelSmall,
                            color = RhiveColors.Magenta
                        )
                        Spacer(modifier = Modifier.height(18.dp))
                        Text(
                            text = callerName,
                            fontSize = 30.sp,
                            fontWeight = FontWeight.Bold,
                            color = RhiveColors.TextPrimary
                        )
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            text = PhoneNumberUtils.formatDisplay(fromPhone),
                            style = MaterialTheme.typography.titleLarge,
                            fontFamily = FontFamily.Monospace,
                            color = RhiveColors.TextSecondary
                        )
                    }

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(bottom = 32.dp),
                        horizontalArrangement = Arrangement.SpaceEvenly
                    ) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Surface(
                                modifier = Modifier
                                    .size(72.dp)
                                    .clip(CircleShape)
                                    .clickable {
                                        ActiveCallStateBus.activeConnection?.onReject()
                                        finish()
                                    },
                                color = RhiveColors.Crimson
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Icon(
                                        imageVector = Icons.Default.CallEnd,
                                        contentDescription = "Decline to Honey",
                                        tint = Color.White,
                                        modifier = Modifier.size(32.dp)
                                    )
                                }
                            }
                            Spacer(modifier = Modifier.height(8.dp))
                            Text("To Honey AI", style = MaterialTheme.typography.labelSmall, color = RhiveColors.TextSecondary)
                        }

                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Surface(
                                modifier = Modifier
                                    .size(72.dp)
                                    .clip(CircleShape)
                                    .clickable {
                                        ActiveCallStateBus.activeConnection?.onAnswer()
                                        startActivity(
                                            Intent(this@IncomingCallActivity, MainActivity::class.java).apply {
                                                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                                                data = android.net.Uri.parse("rhive://call")
                                            }
                                        )
                                        finish()
                                    },
                                color = RhiveColors.Emerald
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Icon(
                                        imageVector = Icons.Default.Call,
                                        contentDescription = "Answer",
                                        tint = RhiveColors.Obsidian,
                                        modifier = Modifier.size(32.dp)
                                    )
                                }
                            }
                            Spacer(modifier = Modifier.height(8.dp))
                            Text("Answer", style = MaterialTheme.typography.labelSmall, color = RhiveColors.Emerald)
                        }
                    }
                }
            }
        }
    }
}
