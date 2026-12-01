package com.rhive.telephony.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Backspace
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.filled.SmartToy
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.rhive.telephony.domain.PhoneNumberUtils
import com.rhive.telephony.ui.theme.RhiveColors

/**
 * Tab 2: 1-Handed Pixel 8 Pro / Pixel 11 Pro Dialpad + Assigned DID Caller ID Picker +
 * Outbound `Dispatch Honey` AI Launcher.
 */
@Composable
fun DialerHoneyScreen(
    digits: String,
    assignedNumbers: List<String>,
    selectedFromNumber: String,
    onDigitClick: (String) -> Unit,
    onBackspace: () -> Unit,
    onSelectFromNumber: (String) -> Unit,
    onPlaceCall: (String) -> Unit,
    onDispatchHoney: (String, String) -> Unit
) {
    var homeownerName by remember { mutableStateOf("") }

    val keypadRows = remember {
        listOf(
            listOf("1" to "", "2" to "ABC", "3" to "DEF"),
            listOf("4" to "GHI", "5" to "JKL", "6" to "MNO"),
            listOf("7" to "PQRS", "8" to "TUV", "9" to "WXYZ"),
            listOf("*" to "", "0" to "+", "#" to "")
        )
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(RhiveColors.Obsidian)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.SpaceBetween
    ) {
        // Top Section: Assigned DID Caller ID Picker
        Column {
            Text(
                text = "OUTBOUND CALLER ID",
                style = MaterialTheme.typography.labelSmall,
                color = RhiveColors.TextMuted
            )
            Spacer(modifier = Modifier.height(6.dp))
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                assignedNumbers.forEach { did ->
                    val selected = did == selectedFromNumber
                    Surface(
                        modifier = Modifier.clickable { onSelectFromNumber(did) },
                        shape = RoundedCornerShape(10.dp),
                        color = if (selected) RhiveColors.MagentaContainer else RhiveColors.SurfaceElevated,
                        border = BorderStroke(
                            1.dp,
                            if (selected) RhiveColors.Magenta else RhiveColors.BorderSubtle
                        )
                    ) {
                        Text(
                            text = PhoneNumberUtils.formatDisplay(did),
                            style = MaterialTheme.typography.labelSmall,
                            color = if (selected) Color.White else RhiveColors.TextSecondary,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(10.dp))

            OutlinedTextField(
                value = homeownerName,
                onValueChange = { homeownerName = it.take(60) },
                placeholder = { Text("Homeowner / Lead Name (optional for Honey AI)") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = RhiveColors.Magenta,
                    unfocusedBorderColor = RhiveColors.BorderSubtle,
                    focusedTextColor = RhiveColors.TextPrimary,
                    unfocusedTextColor = RhiveColors.TextPrimary,
                    focusedContainerColor = RhiveColors.SurfaceDark,
                    unfocusedContainerColor = RhiveColors.SurfaceDark
                )
            )
        }

        // Middle: Formatted Number Readout + Backspace
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center
        ) {
            Text(
                text = if (digits.isBlank()) "Enter number" else PhoneNumberUtils.formatDisplay(digits),
                fontSize = 30.sp,
                fontWeight = FontWeight.Bold,
                fontFamily = FontFamily.Monospace,
                color = if (digits.isBlank()) RhiveColors.TextMuted else RhiveColors.TextPrimary,
                textAlign = TextAlign.Center,
                modifier = Modifier.weight(1f)
            )
            if (digits.isNotEmpty()) {
                IconButton(onClick = onBackspace) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.Backspace,
                        contentDescription = "Backspace",
                        tint = RhiveColors.TextSecondary
                    )
                }
            }
        }

        // Bottom Thumb Zone: 1-Handed Pixel Keypad + Dual Sovereign Launchers
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            keypadRows.forEach { row ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceEvenly
                ) {
                    row.forEach { (num, letters) ->
                        DialpadKey(
                            digit = num,
                            letters = letters,
                            onClick = { onDigitClick(num) }
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(6.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Button(
                    onClick = { onPlaceCall(digits) },
                    enabled = digits.length >= 7,
                    modifier = Modifier
                        .weight(1f)
                        .height(54.dp),
                    shape = RoundedCornerShape(16.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = RhiveColors.Emerald,
                        contentColor = RhiveColors.Obsidian
                    )
                ) {
                    Icon(
                        imageVector = Icons.Default.Call,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("CALL VOIP", style = MaterialTheme.typography.labelLarge)
                }

                Button(
                    onClick = { onDispatchHoney(digits, homeownerName) },
                    enabled = digits.length >= 7,
                    modifier = Modifier
                        .weight(1f)
                        .height(54.dp),
                    shape = RoundedCornerShape(16.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = RhiveColors.Magenta,
                        contentColor = Color.White
                    )
                ) {
                    Icon(
                        imageVector = Icons.Default.SmartToy,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("DISPATCH HONEY", style = MaterialTheme.typography.labelLarge)
                }
            }
        }
    }
}

@Composable
private fun DialpadKey(
    digit: String,
    letters: String,
    onClick: () -> Unit
) {
    Surface(
        modifier = Modifier
            .size(width = 96.dp, height = 62.dp)
            .clip(RoundedCornerShape(18.dp))
            .clickable(onClick = onClick),
        color = RhiveColors.SurfaceElevated,
        border = BorderStroke(1.dp, RhiveColors.BorderSubtle)
    ) {
        Column(
            modifier = Modifier.fillMaxSize(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            Text(
                text = digit,
                fontSize = 24.sp,
                fontWeight = FontWeight.Bold,
                color = RhiveColors.TextPrimary
            )
            if (letters.isNotEmpty()) {
                Text(
                    text = letters,
                    fontSize = 10.sp,
                    letterSpacing = 1.sp,
                    color = RhiveColors.TextMuted
                )
            }
        }
    }
}
