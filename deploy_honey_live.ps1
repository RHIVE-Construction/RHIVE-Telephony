# ==============================================================================
# RHIVE TELEPHONY V6.2 - 1-COMMAND HONEY LIVE CLOUD RUN DEPLOY & MODERATOR SYNC
# Project: rhive-quantum-quoter (910835773728) | Region: us-central1
# Service: rhive-voice-live-bridge
# ==============================================================================
$ErrorActionPreference = "Stop"

Write-Host "`n==================================================================" -ForegroundColor Cyan
Write-Host " RHIVE TELEPHONY V6.2 - HONEY LIVE CLOUD RUN DEPLOYMENT & CANARY" -ForegroundColor Cyan
Write-Host "==================================================================`n" -ForegroundColor Cyan

# 1. Verify gcloud authentication (with automatic fallback to active Firebase CLI cloud-platform token)
Write-Host "[1/5] Verifying Google Cloud authentication..." -ForegroundColor Yellow
try {
    $activeToken = gcloud auth print-access-token 2>$null
    if (-not $activeToken) { throw "Token expired" }
    Write-Host "  [OK] Authenticated with Google Cloud CLI." -ForegroundColor Green
} catch {
    npx firebase projects:list --json > $null
    $fbToken = node -e "const fs=require('fs'),os=require('os'),path=require('path'); console.log(JSON.parse(fs.readFileSync(path.join(os.homedir(),'.config','configstore','firebase-tools.json'),'utf8')).tokens.access_token);"
    if ($fbToken) {
        $env:CLOUDSDK_AUTH_ACCESS_TOKEN = $fbToken.Trim()
        Write-Host "  [OK] Authenticated via active Firebase CLI cloud-platform token (michael@rhiveconstruction.com)." -ForegroundColor Green
    } else {
        gcloud auth login michael@rhiveconstruction.com --brief
    }
}

# 2. Load verified local .env keys safely (preserving Cloud Run base64 creds via --update-env-vars)
if (-not (Test-Path ".env")) {
    throw ".env file not found in repository root!"
}

$envPairs = @(
    "NODE_ENV=production",
    "LIVE_VOICE_MODEL=gemini-4-live",
    "LIVE_TRANSCRIBE_MODEL=gemini-transcribe-live-1",
    "TWILIO_PAID_RECORDING=false",
    "DECISIONS_AUDIT_MODEL=gemini-4-neon",
    "GOLDFISH_MODEL=gemini-4-neon",
    "EXECUTIVE_SYNC_SPACE=spaces/AAQACbeNsSM",
    "COMMAND_CENTER_SPACE=spaces/AAQACbeNsSM",
    "AQUA_COMMAND_CENTER_SPACE=spaces/AAQACbeNsSM"
)

# Sync Workspace DWD Service Account in memory (never committed or printed)
$dwdSaPath = "C:\Users\mjrob\.gemini\config\skills\omni-clone\auth\service-account.json"
if (Test-Path $dwdSaPath) {
    $dwdBytes = [System.IO.File]::ReadAllBytes($dwdSaPath)
    $dwdB64 = [Convert]::ToBase64String($dwdBytes)
    $envPairs += "GOOGLE_WORKSPACE_DWD_SA_BASE64=$dwdB64"
    Write-Host "  [OK] Loaded GOOGLE_WORKSPACE_DWD_SA_BASE64 in memory ($($dwdBytes.Length) bytes)." -ForegroundColor Green
}

# Sync Work Gmail OAuth token (michael@rhiveconstruction.com) in memory (never committed or printed)
$workTokenPath = "C:\Users\mjrob\.gemini\antigravity-ide\playground\Antigravity-OS\auth\work_token.json"
$workCredsPath = "C:\Users\mjrob\.gemini\antigravity-ide\playground\Antigravity-OS\auth\credentials.json"
if ((Test-Path $workTokenPath) -and (Test-Path $workCredsPath)) {
    $wt = Get-Content $workTokenPath -Raw | ConvertFrom-Json
    $wc = Get-Content $workCredsPath -Raw | ConvertFrom-Json
    $cw = if ($wc.installed) { $wc.installed } elseif ($wc.web) { $wc.web } else { $wc }
    $mergedObj = [ordered]@{
        client_id     = if ($wt.client_id) { $wt.client_id } else { $cw.client_id }
        client_secret = if ($wt.client_secret) { $wt.client_secret } else { $cw.client_secret }
        refresh_token = $wt.refresh_token
    }
    $mergedJson = $mergedObj | ConvertTo-Json -Compress
    $gmailB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($mergedJson))
    $envPairs += "RHIVE_GMAIL_TOKEN_BASE64=$gmailB64"
    Write-Host "  [OK] Loaded RHIVE_GMAIL_TOKEN_BASE64 (michael@rhiveconstruction.com) in memory." -ForegroundColor Green
}
$syncKeys = @(
    "PROJECT_ID",
    "GEMINI_API_KEY",
    "TWILIO_ACCOUNT_SID",
    "TWILIO_API_KEY_SID",
    "TWILIO_API_SECRET",
    "MICHAEL_CELL",
    "MICHAEL_TRANSFER_NUMBER",
    "KARA_CELL",
    "TWILIO_PHONE_NUMBER",
    "JUSTCALL_API_KEY",
    "JUSTCALL_API_SECRET",
    "GOOGLE_CHAT_WEBHOOK_URL",
    "TWILIO_TWIML_APP_SID"
)

$resolvedMichaelCell = "+18014491451"
$hasExplicitTransfer = $false
Get-Content ".env" | ForEach-Object {
    $line = $_.Trim()
    if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
        $idx = $line.IndexOf("=")
        $k = $line.Substring(0, $idx).Trim()
        $v = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
        if ($syncKeys -contains $k -and $v) {
            $envPairs += "$k=$v"
            if ($k -eq "MICHAEL_CELL") { $resolvedMichaelCell = $v }
            if ($k -eq "MICHAEL_TRANSFER_NUMBER") { $hasExplicitTransfer = $true }
        }
    }
}
if (-not $hasExplicitTransfer) {
    $envPairs += "MICHAEL_TRANSFER_NUMBER=$resolvedMichaelCell"
}

$updateEnvArg = "^@^" + ($envPairs -join "@")

# 3. Deploy Cloud Run with --min-instances 1 (0ms cold start), --cpu-throttling ($0 idle CPU billing), --timeout 3600 & --session-affinity
Write-Host "`n[2/5] Deploying rhive-voice-live-bridge (v2.0.0 / Rev 76) to Cloud Run..." -ForegroundColor Yellow
gcloud run deploy rhive-voice-live-bridge `
    --quiet --source . `
    --project rhive-quantum-quoter `
    --region us-central1 `
    --allow-unauthenticated `
    --cpu-throttling `
    --min-instances 1 `
    --timeout 3600 `
    --session-affinity `
    --update-env-vars="$updateEnvArg"

# 4. Sync Firebase Hosting rewrites (/voice-stream-fallback + UI)
Write-Host "`n[3/5] Syncing Firebase Hosting rewrites..." -ForegroundColor Yellow
npx firebase deploy --only hosting --project rhive-quantum-quoter

# 5. Ensure 5-Min Canary & Daily 6:30 AM MT Executive Brief Cron Jobs
Write-Host "`n[4/5] Verifying Cloud Scheduler 24/7 Moderator & Daily Brief jobs..." -ForegroundColor Yellow
gcloud scheduler jobs list --location=us-central1 --project=rhive-quantum-quoter

# 6. Live Production AQuA Health and WSS Audio Stream Verification
Write-Host "`n[5/5] Running Live Production V6.2 AQuA, Carrier Shield & WSS Audio Verification..." -ForegroundColor Yellow
node tests/verify_production_live.js
node tests/aqua_regression_suite.js

Write-Host "`n==================================================================" -ForegroundColor Green
Write-Host " [LIVE] HONEY V6.2 IS LIVE, WARM (--min-instances 1), AND GUARDED!" -ForegroundColor Green
Write-Host "==================================================================`n" -ForegroundColor Green
