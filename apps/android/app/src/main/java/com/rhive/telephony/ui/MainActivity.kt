package com.rhive.telephony.ui

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import com.rhive.telephony.ui.theme.RhivePixelTheme

/**
 * Main Activity hosting the 3-Tab Elon-Minimalist Pixel Cockpit & handling Glance Widget deep links.
 */
class MainActivity : ComponentActivity() {

    private val viewModel: RhiveViewModel by viewModels()

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { _ ->
        // Permissions handled cleanly; ZeroTaxLocalAudioRecorder & Telecom gracefully check at runtime
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        requestRuntimeVoipPermissions()
        dispatchWidgetIntent(intent)

        setContent {
            RhivePixelTheme {
                val state by viewModel.uiState.collectAsState()
                RhiveMainScreen(state = state, viewModel = viewModel)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        dispatchWidgetIntent(intent)
    }

    private fun dispatchWidgetIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme != "rhive") return
        val action = data.host
        val phone = data.getQueryParameter("phone")
        viewModel.handleDeepLink(action = action, phone = phone)
    }

    private fun requestRuntimeVoipPermissions() {
        val required = mutableListOf(Manifest.permission.RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            required.add(Manifest.permission.BLUETOOTH_CONNECT)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            required.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        permissionLauncher.launch(required.toTypedArray())
    }
}
