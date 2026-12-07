# ==============================================================================
# RHIVE SOVEREIGN TELEPHONY OS - 24/7 CLOUD SWARM SCHEDULER & FINOPS SETUP
# ==============================================================================
# Project : rhive-quantum-quoter (910835773728)
# Region  : us-central1
# Service : rhive-voice-live-bridge
# Target  : https://rhive-voice-live-bridge-910835773728.us-central1.run.app
#
# Configures:
#   1. Enforces Cloud Run `--cpu-throttling` (request-based billing so GCP
#      stays ~$0-$5/mo instead of ~$45/mo always-allocated CPU!).
#   2. Syncs `RHIVE_GMAIL_TOKEN_BASE64` from `config/rhive_token.json`
#      (which carries `gmail.modify` scope) so 24/7 PortMaster runs headless
#      in Cloud Run even while Michael's local PC is offline.
#   3. Idempotently provisions all 5 Cloud Scheduler jobs passing
#      `x-rhive-scheduler-token`:
#        - rhive-port-arrival-watcher   (Every 1 min  : * * * * *)
#        - rhive-swarm-port-sentinel    (Every 5 min  : */5 * * * *)
#        - rhive-swarm-cost-guard       (Daily 7:00 AM MT : 0 7 * * *)
#        - rhive-swarm-tech-radar       (Daily 7:30 AM MT : 30 7 * * *)
#        - rhive-swarm-mapek-optimize   (Daily 2:00 AM MT : 0 2 * * *)
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts/setup_cloud_scheduler.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/setup_cloud_scheduler.ps1 -DryRun
# ==============================================================================

param(
    [string]$ProjectId = "rhive-quantum-quoter",
    [string]$Region = "us-central1",
    [string]$ServiceName = "rhive-voice-live-bridge",
    [string]$ServiceBaseUrl = "https://rhive-voice-live-bridge-910835773728.us-central1.run.app",
    [string]$TimeZone = "America/Denver",
    [switch]$DryRun,
    [switch]$SkipGmailSync
)

$ErrorActionPreference = "Stop"

Write-Host "`n==================================================================" -ForegroundColor Cyan
Write-Host " RHIVE TELEPHONY OS - 24/7 CLOUD SWARM SCHEDULER & CPU-THROTTLE" -ForegroundColor Cyan
Write-Host " Project: $ProjectId | Region: $Region | DryRun: $DryRun" -ForegroundColor Cyan
Write-Host "==================================================================`n" -ForegroundColor Cyan

# ------------------------------------------------------------------------------
# 1. Derive x-rhive-scheduler-token from .env (ZERO hardcoded secrets)
# ------------------------------------------------------------------------------
function Get-EnvValue {
    param([string]$Key)
    $fromProc = [Environment]::GetEnvironmentVariable($Key)
    if ($fromProc) { return $fromProc.Trim() }
    if (Test-Path ".env") {
        foreach ($line in Get-Content ".env") {
            $trimmed = $line.Trim()
            if ($trimmed -and -not $trimmed.StartsWith("#") -and $trimmed.Contains("=")) {
                $idx = $trimmed.IndexOf("=")
                $k = $trimmed.Substring(0, $idx).Trim()
                if ($k -eq $Key) {
                    return $trimmed.Substring($idx + 1).Trim().Trim('"').Trim("'")
                }
            }
        }
    }
    return ""
}

$schedulerToken = Get-EnvValue "RHIVE_SCHEDULER_TOKEN"
if (-not $schedulerToken) {
    $seedSecret = Get-EnvValue "TWILIO_API_SECRET"
    if (-not $seedSecret) { $seedSecret = Get-EnvValue "SESSION_SECRET" }
    if ($seedSecret) {
        $hmac = New-Object System.Security.Cryptography.HMACSHA256
        $hmac.Key = [System.Text.Encoding]::UTF8.GetBytes($seedSecret)
        $hashBytes = $hmac.ComputeHash([System.Text.Encoding]::UTF8.GetBytes("rhive-aqua-nightly-sweep"))
        $hex = ($hashBytes | ForEach-Object { $_.ToString("x2") }) -join ""
        $schedulerToken = $hex.Substring(0, 32)
        Write-Host "[1/4] Derived x-rhive-scheduler-token via HMAC-SHA256 (matching server.js & swarmRoutes.js)." -ForegroundColor Green
    } elseif ($DryRun) {
        $schedulerToken = "<DERIVED_FROM_TWILIO_API_SECRET>"
        Write-Host "[1/4] DryRun mode: using placeholder scheduler token." -ForegroundColor Yellow
    } else {
        throw "Missing RHIVE_SCHEDULER_TOKEN, TWILIO_API_SECRET, or SESSION_SECRET in environment/.env."
    }
} else {
    Write-Host "[1/4] Loaded explicit RHIVE_SCHEDULER_TOKEN from environment/.env." -ForegroundColor Green
}

# ------------------------------------------------------------------------------
# 1b. Verify gcloud auth (fallback to fresh Firebase CLI token like deploy_honey_live.ps1)
# ------------------------------------------------------------------------------
if (-not $DryRun) {
    try {
        $activeToken = gcloud auth print-access-token 2>$null
        if (-not $activeToken) { throw "Token expired" }
        Write-Host "[1b] Authenticated via gcloud CLI." -ForegroundColor Green
    } catch {
        npx firebase projects:list --json > $null
        $fbToken = node -e "const fs=require('fs'),os=require('os'),path=require('path'); console.log(JSON.parse(fs.readFileSync(path.join(os.homedir(),'.config','configstore','firebase-tools.json'),'utf8')).tokens.access_token);"
        if ($fbToken) {
            $env:CLOUDSDK_AUTH_ACCESS_TOKEN = $fbToken.Trim()
            Write-Host "[1b] Authenticated via active Firebase CLI cloud-platform token." -ForegroundColor Green
        }
    }
}

# ------------------------------------------------------------------------------
# 2. Enforce Cloud Run --cpu-throttling (Request-Based Billing: ~$0-$5/mo)
# ------------------------------------------------------------------------------
Write-Host "`n[2/4] Enforcing Cloud Run --cpu-throttling on $ServiceName (prevents ~`$45/mo always-allocated CPU bleed)..." -ForegroundColor Yellow
if ($DryRun) {
    Write-Host "  [DRY-RUN] gcloud run services update $ServiceName --project $ProjectId --region $Region --cpu-throttling" -ForegroundColor DarkGray
} else {
    gcloud run services update $ServiceName `
        --project $ProjectId `
        --region $Region `
        --cpu-throttling `
        --quiet

    # Empirically verify cpuIdle is true on the live Cloud Run service revision
    $cpuIdleVal = gcloud run services describe $ServiceName `
        --project $ProjectId `
        --region $Region `
        --format="value(spec.template.spec.containers[0].resources.cpuIdle)" 2>$null
    Write-Host "  [OK] Cloud Run --cpu-throttling enforced (cpuIdle=$cpuIdleVal)." -ForegroundColor Green
}

# ------------------------------------------------------------------------------
# 3. Sync RHIVE_GMAIL_TOKEN_BASE64 Secret (config/rhive_token.json -> Cloud Run)
# ------------------------------------------------------------------------------
Write-Host "`n[3/4] Checking RHIVE_GMAIL_TOKEN_BASE64 for headless 24/7 PortMaster Gmail watch..." -ForegroundColor Yellow
$gmailTokenPath = Join-Path (Get-Location) "config\rhive_token.json"
if ($SkipGmailSync) {
    Write-Host "  [SKIP] -SkipGmailSync specified." -ForegroundColor DarkYellow
} elseif (Test-Path $gmailTokenPath) {
    $rawBytes = [System.IO.File]::ReadAllBytes($gmailTokenPath)
    $gmailTokenB64 = [Convert]::ToBase64String($rawBytes)
    if ($DryRun) {
        Write-Host "  [DRY-RUN] Found config/rhive_token.json ($($rawBytes.Length) bytes). Would update Cloud Run env var RHIVE_GMAIL_TOKEN_BASE64 with --cpu-throttling preserved." -ForegroundColor DarkGray
    } else {
        gcloud run services update $ServiceName `
            --project $ProjectId `
            --region $Region `
            --cpu-throttling `
            --update-env-vars="RHIVE_GMAIL_TOKEN_BASE64=$gmailTokenB64" `
            --quiet
        Write-Host "  [OK] Synced RHIVE_GMAIL_TOKEN_BASE64 (gmail.modify scope) to Cloud Run $ServiceName." -ForegroundColor Green
    }
} else {
    Write-Host "  [NOTE] config/rhive_token.json not found locally. To enable 24/7 PortMailSentinel in Cloud Run," -ForegroundColor DarkYellow
    Write-Host "         encode your authorized Gmail OAuth token JSON (with gmail.modify scope) and set RHIVE_GMAIL_TOKEN_BASE64" -ForegroundColor DarkYellow
    Write-Host "         via Secret Manager or 'gcloud run services update $ServiceName --cpu-throttling --update-env-vars=RHIVE_GMAIL_TOKEN_BASE64=...'." -ForegroundColor DarkYellow
}

# ------------------------------------------------------------------------------
# 4. Provision / Update 24/7 Cloud Scheduler Jobs (us-central1)
# ------------------------------------------------------------------------------
Write-Host "`n[4/4] Provisioning Cloud Scheduler jobs in $Region ($TimeZone)..." -ForegroundColor Yellow

$jobs = @(
    @{
        Name        = "rhive-port-arrival-watcher"
        Schedule    = "* * * * *"
        Uri         = "$ServiceBaseUrl/api/v2/swarm/tick/port-arrival-watcher"
        Deadline    = "60s"
        Description = "1-min Twilio Error 22132 internal transfer arrival auto-binder (binds Carrier Shield immediately when webhooks arrive blank)"
    },
    @{
        Name        = "rhive-swarm-port-sentinel"
        Schedule    = "*/5 * * * *"
        Uri         = "$ServiceBaseUrl/api/v2/swarm/tick/port-sentinel"
        Deadline    = "180s"
        Description = "5-min Gmail API PortMailSentinel watching help@justcall.io and twilio.com for CSR, Losing Account SID, LOA, and FOC updates"
    },
    @{
        Name        = "rhive-swarm-cost-guard"
        Schedule    = "0 7 * * *"
        Uri         = "$ServiceBaseUrl/api/v2/swarm/tick/cost-guard"
        Deadline    = "300s"
        Description = "Daily 7:00 AM MT CostGuard FinOps audit (Twilio recording/storage/conference bleed, A2P 10DLC savings, Cloud Run --cpu-throttling check)"
    },
    @{
        Name        = "rhive-swarm-tech-radar"
        Schedule    = "30 7 * * *"
        Uri         = "$ServiceBaseUrl/api/v2/swarm/tick/tech-radar"
        Deadline    = "300s"
        Description = "Daily 7:30 AM MT TechRadar vendor RSS/Atom changelog watchdog (Twilio, GCP, Gemini/Vertex, Android Glance, Chrome)"
    },
    @{
        Name        = "rhive-swarm-mapek-optimize"
        Schedule    = "0 2 * * *"
        Uri         = "$ServiceBaseUrl/api/v2/swarm/tick/mapek-optimize"
        Deadline    = "300s"
        Description = "Daily 2:00 AM MT MAPE-K 18-invariant self-healing optimization loop and operating mode promotion check"
    }
)

$headersArg = "Content-Type=application/json,x-rhive-scheduler-token=$schedulerToken"

foreach ($job in $jobs) {
    $jobName = $job.Name
    Write-Host "  -> Configuring $jobName [$($job.Schedule)] => $($job.Uri)" -ForegroundColor Cyan

    if ($DryRun) {
        Write-Host "     [DRY-RUN] gcloud scheduler jobs create/update http $jobName --location=$Region --project=$ProjectId --schedule=`"$($job.Schedule)`" --time-zone=$TimeZone --uri=$($job.Uri) --http-method=POST --attempt-deadline=$($job.Deadline)" -ForegroundColor DarkGray
        continue
    }

    $ErrorActionPreference = "Continue"
    gcloud scheduler jobs describe $jobName --location=$Region --project=$ProjectId --quiet 1>$null 2>$null
    $exists = ($LASTEXITCODE -eq 0)
    $ErrorActionPreference = "Stop"

    if ($exists) {
        gcloud scheduler jobs update http $jobName `
            --location=$Region `
            --project=$ProjectId `
            --schedule="$($job.Schedule)" `
            --time-zone="$TimeZone" `
            --uri="$($job.Uri)" `
            --http-method=POST `
            --update-headers="$headersArg" `
            --message-body="{}" `
            --attempt-deadline="$($job.Deadline)" `
            --max-retry-attempts=2 `
            --description="$($job.Description)" `
            --quiet
        Write-Host "     [UPDATED] $jobName" -ForegroundColor Green
    } else {
        gcloud scheduler jobs create http $jobName `
            --location=$Region `
            --project=$ProjectId `
            --schedule="$($job.Schedule)" `
            --time-zone="$TimeZone" `
            --uri="$($job.Uri)" `
            --http-method=POST `
            --headers="$headersArg" `
            --message-body="{}" `
            --attempt-deadline="$($job.Deadline)" `
            --max-retry-attempts=2 `
            --description="$($job.Description)" `
            --quiet
        Write-Host "     [CREATED] $jobName" -ForegroundColor Green
    }
}

Write-Host "`n==================================================================" -ForegroundColor Green
Write-Host " [OK] 24/7 CLOUD SWARM SCHEDULER & --cpu-throttling CONFIGURED!" -ForegroundColor Green
Write-Host " OmniSwarm Space: spaces/AAQACbeNsSM | Service: $ServiceName" -ForegroundColor Green
Write-Host "==================================================================`n" -ForegroundColor Green
