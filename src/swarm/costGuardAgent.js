/**
 * ============================================================================
 * RHIVE TELEPHONY OS - COSTGUARD DAILY FINOPS & ZERO-TAX WATCHDOG
 * ============================================================================
 * Audits and enforces RHIVE's $0-Bleed Telephony & Cloud Run FinOps policy:
 *   1. Twilio Usage Audit (`/Usage/Records/ThisMonth.json`):
 *        - Flags ANY non-zero bleed on `recordings`, `recordingstorage`
 *          (including legacy stored minutes sitting in Twilio), `conferences`,
 *          or `speech-recognition` / `transcriptions`.
 *   2. A2P 10DLC Campaign Fee Audit:
 *        - Checks Messaging Service `MG9e8bff30d3f2a2807c01157822c3a16d`
 *          campaign use-case (`CUSTOMER_CARE` $10/mo vs `LOW_VOLUME_MIXED`
 *          $1.50/mo -> $102/yr savings opportunity).
 *   3. GCP Cloud Run Config Audit:
 *        - Flags if `--no-cpu-throttling` (`cpuIdle: false` or annotation
 *          `run.googleapis.com/cpu-throttling: "false"`) is enabled (~$45/mo
 *          always-allocated CPU bleed vs ~$0-$5/mo request-based throttling).
 *   4. Automatic Failover Recording Purge to Google Drive:
 *        - Archives Twilio failover recordings to Google Drive folder
 *          `12lBD5utLPAq00gF-SWMwUQtyCyAMFO_3` and calls Twilio DELETE ONLY
 *          AFTER verified Drive backup confirmation (Tier 0 Auto-Heal gated
 *          by circuit breakers).
 *   5. Daily Budget Ceiling Enforcement + Firestore Cost Snapshot
 *      (`cost_guard_snapshots/{YYYY-MM-DD}`, User Rule [3]: zero .set()/.delete()).
 * ============================================================================
 */

const {
  OMNI_SWARM_SPACE,
  MICHAEL_USER_MENTION,
  postToOmniSwarm
} = require('./omniChatWebhook');
const {
  DEFAULT_GAINING_ACCOUNT_SID,
  CARRIER_SHIELD_SIDS
} = require('./portMasterAgent');
const { createInMemorySwarmStore } = require('./swarmOrchestrator');

const TWILIO_DRIVE_FOLDER_ID =
  process.env.TWILIO_DRIVE_FOLDER_ID || '12lBD5utLPAq00gF-SWMwUQtyCyAMFO_3';

const DEFAULT_GCP_PROJECT = process.env.GOOGLE_CLOUD_PROJECT || 'rhive-quantum-quoter';
const DEFAULT_GCP_REGION = process.env.GCP_REGION || 'us-central1';
const DEFAULT_CLOUD_RUN_SERVICE = process.env.K_SERVICE || 'rhive-voice-live-bridge';

const DEFAULT_DAILY_BUDGET_USD = Number(process.env.COST_GUARD_DAILY_BUDGET_USD || 5.0);
const DEFAULT_MONTHLY_BUDGET_USD = Number(process.env.COST_GUARD_MONTHLY_BUDGET_USD || 50.0);

const A2P_CAMPAIGN_FEES_USD = Object.freeze({
  CUSTOMER_CARE: 10.0,
  LOW_VOLUME_MIXED: 1.5
});

const BLEED_CATEGORY_RULES = Object.freeze([
  {
    key: 'recording',
    match: (cat) => /^recordings?$|calls-recordings|^recording$/i.test(cat),
    label: 'Twilio Per-Minute Recording Tax ($0.0025/min)',
    remediation: 'Verify ZERO <Dial record=...> TwiML; use zero-tax Cloud Run / WebRTC local recorder.'
  },
  {
    key: 'recordingstorage',
    match: (cat) => /recording[\-_]?storage|recordings[\-_]?storage/i.test(cat),
    label: 'Twilio Compounding Recording Storage Tax ($0.0005/min/mo forever)',
    remediation: 'Archive all Twilio MP3s to Google Drive and purge from Twilio to eliminate compounding storage fee.'
  },
  {
    key: 'conference',
    match: (cat) => /^conferences?$|calls-conference/i.test(cat),
    label: 'Twilio 1:1 Conference Add-On Fee ($0.0036/min)',
    remediation: 'Ensure 1:1 direct calls use plain <Dial> and reserve <Conference> exclusively for warm transfers / 3-way.'
  },
  {
    key: 'speech-recognition',
    match: (cat) => /speech[\-_]?recognition|transcriptions?|voice-insights-speech/i.test(cat),
    label: 'Twilio Speech-Recognition / Transcription Tax',
    remediation: 'Route transcription through Gemini Live / Decisions API instead of Twilio paid speech add-on.'
  }
]);

function buildTwilioAuthHeader(twilioAuth = {}) {
  const user =
    twilioAuth.apiKeySid ||
    process.env.TWILIO_API_KEY_SID ||
    twilioAuth.accountSid ||
    process.env.TWILIO_ACCOUNT_SID ||
    '';
  const pass =
    twilioAuth.apiSecret ||
    process.env.TWILIO_API_SECRET ||
    twilioAuth.authToken ||
    process.env.TWILIO_AUTH_TOKEN ||
    '';
  if (!user || !pass) {
    throw new Error('Missing Twilio credentials for CostGuard audit.');
  }
  return 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
}

async function fetchJson(url, options = {}, httpFetch = fetch) {
  const res = await httpFetch(url, options);
  const text = typeof res.text === 'function' ? await res.text() : JSON.stringify(res.data || {});
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch (_) {
    data = { raw: text };
  }
  return { ok: Boolean(res.ok), status: Number(res.status || (res.ok ? 200 : 500)), data };
}

// ============================================================================
// 1. TWILIO USAGE BLEED AUDITOR
// ============================================================================

async function auditTwilioUsage({
  accountSid = DEFAULT_GAINING_ACCOUNT_SID,
  twilioAuth = {},
  httpFetch = fetch
} = {}) {
  const url = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Usage/Records/ThisMonth.json?PageSize=200`;
  const res = await fetchJson(
    url,
    { headers: { Authorization: buildTwilioAuthHeader(twilioAuth) } },
    httpFetch
  );

  if (!res.ok) {
    return {
      ok: false,
      error: res.data?.message || `Twilio Usage API HTTP ${res.status}`,
      bleedDetected: false,
      bleedItems: [],
      mtdSpendUsd: 0
    };
  }

  const records = res.data?.usage_records || [];
  const bleedItems = [];
  let totalPriceUsd = 0;
  let hasTotalPriceRecord = false;
  let recordingStorageMinutes = 0;
  let recordingCount = 0;

  for (const rec of records) {
    const category = String(rec.category || '').trim().toLowerCase();
    const count = Number(rec.count || 0);
    const usage = Number(rec.usage || 0);
    const price = Number(rec.price || 0);

    if (category === 'totalprice') {
      totalPriceUsd = price;
      hasTotalPriceRecord = true;
      continue;
    }

    for (const rule of BLEED_CATEGORY_RULES) {
      if (rule.match(category)) {
        if (count > 0 || usage > 0 || price > 0) {
          bleedItems.push({
            bleedType: rule.key,
            category,
            label: rule.label,
            count,
            usage,
            usageUnit: rec.usage_unit || '',
            priceUsd: Math.round(price * 10000) / 10000,
            remediation: rule.remediation
          });
          if (rule.key === 'recordingstorage') {
            recordingStorageMinutes += usage || count;
          }
          if (rule.key === 'recording') {
            recordingCount += count;
          }
        }
        break;
      }
    }
  }

  if (!hasTotalPriceRecord) {
    totalPriceUsd = records.reduce((acc, r) => acc + Number(r.price || 0), 0);
  }
  totalPriceUsd = Math.round(totalPriceUsd * 10000) / 10000;

  return {
    ok: true,
    accountSid,
    recordsAudited: records.length,
    mtdSpendUsd: totalPriceUsd,
    bleedDetected: bleedItems.length > 0,
    bleedItems,
    recordingStorageMinutes: Math.round(recordingStorageMinutes * 100) / 100,
    recordingCount,
    hasFailoverRecordingsToPurge: recordingStorageMinutes > 0 || recordingCount > 0
  };
}

// ============================================================================
// 2. A2P 10DLC CAMPAIGN FEE AUDITOR (CUSTOMER_CARE $10/mo vs LOW_VOLUME_MIXED $1.50/mo)
// ============================================================================

async function auditA2pCampaignFee({
  messagingServiceSid = CARRIER_SHIELD_SIDS.messagingServiceSid,
  twilioAuth = {},
  httpFetch = fetch,
  campaignOverride = null
} = {}) {
  let campaigns = [];
  if (campaignOverride) {
    campaigns = Array.isArray(campaignOverride) ? campaignOverride : [campaignOverride];
  } else {
    const url = `https://messaging.twilio.com/v1/Services/${messagingServiceSid}/Compliance/Usa2p`;
    const res = await fetchJson(
      url,
      { headers: { Authorization: buildTwilioAuthHeader(twilioAuth) } },
      httpFetch
    );
    if (!res.ok) {
      return {
        ok: false,
        skipped: true,
        reason: `A2P Compliance API HTTP ${res.status}`,
        savingsOpportunityDetected: false
      };
    }
    campaigns = res.data?.compliance || res.data?.us_app_to_person || [];
  }

  const findings = [];
  for (const camp of campaigns) {
    const useCase = String(camp.us_app_to_person_usecase || camp.usecase || '').toUpperCase();
    const campaignId = camp.campaign_id || camp.sid || 'UNKNOWN';
    if (useCase === 'CUSTOMER_CARE') {
      const currentMonthlyUsd = A2P_CAMPAIGN_FEES_USD.CUSTOMER_CARE;
      const targetMonthlyUsd = A2P_CAMPAIGN_FEES_USD.LOW_VOLUME_MIXED;
      const monthlySavingsUsd = Math.round((currentMonthlyUsd - targetMonthlyUsd) * 100) / 100;
      const annualSavingsUsd = Math.round(monthlySavingsUsd * 12 * 100) / 100;
      findings.push({
        campaignId,
        messagingServiceSid,
        currentUseCase: useCase,
        recommendedUseCase: 'LOW_VOLUME_MIXED',
        currentMonthlyUsd,
        recommendedMonthlyUsd: targetMonthlyUsd,
        monthlySavingsUsd,
        annualSavingsUsd,
        recommendation: `Migrate A2P 10DLC campaign ${campaignId} from CUSTOMER_CARE ($${currentMonthlyUsd}/mo) to LOW_VOLUME_MIXED ($${targetMonthlyUsd}/mo) to save $${monthlySavingsUsd}/mo ($${annualSavingsUsd}/yr).`
      });
    }
  }

  return {
    ok: true,
    campaignsChecked: campaigns.length,
    savingsOpportunityDetected: findings.length > 0,
    totalAnnualSavingsUsd: findings.reduce((s, f) => s + f.annualSavingsUsd, 0),
    findings
  };
}

// ============================================================================
// 3. GCP CLOUD RUN CPU-THROTTLING CONFIGURATION AUDITOR
// ============================================================================

async function auditCloudRunConfig({
  projectId = DEFAULT_GCP_PROJECT,
  region = DEFAULT_GCP_REGION,
  serviceName = DEFAULT_CLOUD_RUN_SERVICE,
  cloudRunServiceConfig = null,
  gcpAccessToken = null,
  httpFetch = fetch
} = {}) {
  let svc = cloudRunServiceConfig;

  if (!svc) {
    if (!gcpAccessToken) {
      return {
        ok: true,
        skipped: true,
        reason: 'NO_GCP_TOKEN_OR_CONFIG_PROVIDED',
        cpuThrottlingEnabled: null,
        issues: []
      };
    }
    const url = `https://run.googleapis.com/v2/projects/${projectId}/locations/${region}/services/${serviceName}`;
    const res = await fetchJson(
      url,
      { headers: { Authorization: `Bearer ${gcpAccessToken}` } },
      httpFetch
    );
    if (!res.ok) {
      return {
        ok: false,
        error: res.data?.error?.message || `Cloud Run API HTTP ${res.status}`,
        issues: []
      };
    }
    svc = res.data;
  }

  const template = svc?.template || svc?.spec?.template || {};
  const containers = template?.containers || template?.spec?.containers || [];
  const primaryContainer = containers[0] || {};
  const annotations = {
    ...(svc?.annotations || {}),
    ...(template?.annotations || {}),
    ...(svc?.metadata?.annotations || {}),
    ...(template?.metadata?.annotations || {})
  };

  // Cloud Run v2 exposes `resources.cpuIdle: true` when `--cpu-throttling` is ON,
  // and `resources.cpuIdle: false` when `--no-cpu-throttling` (CPU always allocated) is set!
  // Legacy v1/Knative exposes annotation `run.googleapis.com/cpu-throttling: "false"`.
  const cpuIdleFlag = primaryContainer?.resources?.cpuIdle;
  const legacyThrottleAnnot = String(annotations['run.googleapis.com/cpu-throttling'] ?? '').toLowerCase();

  const cpuAlwaysAllocated =
    cpuIdleFlag === false || legacyThrottleAnnot === 'false';

  const issues = [];
  if (cpuAlwaysAllocated) {
    issues.push({
      code: 'CRITICAL_GCP_CPU_ALWAYS_ALLOCATED',
      severity: 'CRITICAL',
      serviceName,
      estimatedMonthlyWasteUsd: 40.0,
      message:
        `Cloud Run service "${serviceName}" has CPU always-allocated (cpuIdle=false / --no-cpu-throttling)! ` +
        `This spikes GCP cost to ~$45/mo instead of ~$0-$5/mo. Re-apply --cpu-throttling immediately.`
    });
  }

  const minInstances = Number(
    template?.scaling?.minInstanceCount ?? annotations['autoscaling.knative.dev/minScale'] ?? 0
  );
  if (minInstances > 2) {
    issues.push({
      code: 'HIGH_MIN_INSTANCES',
      severity: 'WARN',
      serviceName,
      minInstances,
      message: `Cloud Run service "${serviceName}" has minInstanceCount=${minInstances} (> 2). Verify intended baseline.`
    });
  }

  return {
    ok: true,
    serviceName,
    projectId,
    region,
    cpuThrottlingEnabled: !cpuAlwaysAllocated,
    minInstances,
    healthy: issues.length === 0,
    issues
  };
}

// ============================================================================
// 4. AUTOMATIC FAILOVER RECORDING PURGE TO GOOGLE DRIVE (VERIFIED BACKUP FIRST!)
// ============================================================================

async function purgeFailoverRecordingsToDrive({
  accountSid = DEFAULT_GAINING_ACCOUNT_SID,
  twilioAuth = {},
  httpFetch = fetch,
  driveUploader = null,
  dryRun = false,
  maxPerRun = 25
} = {}) {
  const listUrl = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Recordings.json?PageSize=${maxPerRun}`;
  const listRes = await fetchJson(
    listUrl,
    { headers: { Authorization: buildTwilioAuthHeader(twilioAuth) } },
    httpFetch
  );

  if (!listRes.ok) {
    return {
      ok: false,
      error: listRes.data?.message || `Twilio Recordings list HTTP ${listRes.status}`,
      purgedCount: 0,
      skippedCount: 0,
      results: []
    };
  }

  const recordings = listRes.data?.recordings || [];
  const results = [];
  let purgedCount = 0;
  let skippedCount = 0;

  for (const rec of recordings) {
    const recSid = rec.sid;
    const callSid = rec.call_sid || 'UNKNOWN';
    const durationSec = Number(rec.duration || 0);
    const mp3Url = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Recordings/${recSid}.mp3`;

    if (dryRun) {
      skippedCount += 1;
      results.push({ recordingSid: recSid, callSid, durationSec, status: 'dry_run_skipped' });
      continue;
    }

    if (typeof driveUploader !== 'function') {
      skippedCount += 1;
      results.push({
        recordingSid: recSid,
        callSid,
        status: 'skipped_no_drive_uploader',
        reason: 'Refusing to delete Twilio recording without verified Drive backup uploader.'
      });
      continue;
    }

    // Step 1: Download MP3 from Twilio
    const mp3Res = await httpFetch(mp3Url, {
      headers: { Authorization: buildTwilioAuthHeader(twilioAuth) }
    });
    if (!mp3Res.ok) {
      skippedCount += 1;
      results.push({
        recordingSid: recSid,
        callSid,
        status: 'download_failed_not_deleted',
        httpStatus: mp3Res.status
      });
      continue;
    }

    const audioBuffer =
      typeof mp3Res.arrayBuffer === 'function'
        ? Buffer.from(await mp3Res.arrayBuffer())
        : Buffer.from(mp3Res.buffer || 'mock-mp3');

    // Step 2: Upload to Google Drive & require strict verification BEFORE Twilio DELETE
    let backupRes = null;
    try {
      backupRes = await driveUploader({
        recordingSid: recSid,
        callSid,
        durationSec,
        folderId: TWILIO_DRIVE_FOLDER_ID,
        fileName: `${callSid}_${recSid}.mp3`,
        mimeType: 'audio/mpeg',
        buffer: audioBuffer
      });
    } catch (uploadErr) {
      skippedCount += 1;
      results.push({
        recordingSid: recSid,
        callSid,
        status: 'drive_upload_error_not_deleted',
        error: uploadErr.message
      });
      continue;
    }

    if (!backupRes || !backupRes.verified || !backupRes.driveFileId) {
      skippedCount += 1;
      results.push({
        recordingSid: recSid,
        callSid,
        status: 'drive_unverified_not_deleted',
        reason: 'Drive backup lacked verified=true or driveFileId; Twilio recording preserved.'
      });
      continue;
    }

    // Step 3: Safe Twilio DELETE ONLY after verified Drive archival
    const delUrl = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Recordings/${recSid}.json`;
    const delRes = await httpFetch(delUrl, {
      method: 'DELETE',
      headers: { Authorization: buildTwilioAuthHeader(twilioAuth) }
    });

    if (delRes.ok || delRes.status === 204) {
      purgedCount += 1;
      results.push({
        recordingSid: recSid,
        callSid,
        durationSec,
        driveFileId: backupRes.driveFileId,
        status: 'archived_and_purged'
      });
    } else {
      skippedCount += 1;
      results.push({
        recordingSid: recSid,
        callSid,
        driveFileId: backupRes.driveFileId,
        status: 'archived_delete_failed',
        httpStatus: delRes.status
      });
    }
  }

  return {
    ok: true,
    totalFound: recordings.length,
    purgedCount,
    skippedCount,
    results
  };
}

// ============================================================================
// 5. COSTGUARD AGENT FACTORY
// ============================================================================

function createCostGuardAgent({
  store = null,
  orchestrator = null,
  accountSid = DEFAULT_GAINING_ACCOUNT_SID,
  twilioAuth = {},
  httpFetch = fetch,
  driveUploader = null,
  cloudRunServiceConfig = null,
  gcpAccessToken = null,
  campaignOverride = null,
  chatDispatcher = postToOmniSwarm,
  dailyBudgetUsd = DEFAULT_DAILY_BUDGET_USD,
  monthlyBudgetUsd = DEFAULT_MONTHLY_BUDGET_USD,
  nowFn = () => Date.now()
} = {}) {
  const resolvedStore = store || orchestrator?.store || createInMemorySwarmStore();

  async function runCostGuardAudit({ autoPurgeFailoverRecordings = true } = {}) {
    const nowDate = new Date(nowFn());
    const dateKey = nowDate.toISOString().slice(0, 10);

    // 1. Audit Twilio Usage Bleed
    const twilioAudit = await auditTwilioUsage({ accountSid, twilioAuth, httpFetch });

    // 2. Audit A2P 10DLC Campaign Fee Optimization ($10/mo vs $1.50/mo)
    const a2pAudit = await auditA2pCampaignFee({
      messagingServiceSid: CARRIER_SHIELD_SIDS.messagingServiceSid,
      twilioAuth,
      httpFetch,
      campaignOverride
    });

    // 3. Audit GCP Cloud Run CPU Throttling Configuration
    const cloudRunAudit = await auditCloudRunConfig({
      cloudRunServiceConfig,
      gcpAccessToken,
      httpFetch
    });

    // 4. Auto-Purge Failover Recordings to Drive (Tier 0 Auto-Heal gated by Circuit Breaker)
    let purgeResult = { ok: true, skipped: true, purgedCount: 0, results: [] };
    if (autoPurgeFailoverRecordings && twilioAudit.hasFailoverRecordingsToPurge) {
      let cbAllowed = true;
      if (orchestrator && typeof orchestrator.checkCircuitBreaker === 'function') {
        const cb = await orchestrator.checkCircuitBreaker({ kind: 'auto_fix', estimatedSpendUsd: 0 });
        cbAllowed = cb.allowed;
      }
      if (cbAllowed) {
        purgeResult = await purgeFailoverRecordingsToDrive({
          accountSid,
          twilioAuth,
          httpFetch,
          driveUploader,
          dryRun: false
        });
        if (purgeResult.purgedCount > 0 && orchestrator?.recordCircuitBreakerUsage) {
          await orchestrator.recordCircuitBreakerUsage({ kind: 'auto_fix', spendUsd: 0 });
        }
      } else {
        purgeResult = { ok: false, blockedByCircuitBreaker: true, purgedCount: 0, results: [] };
      }
    }

    // 5. Budget Ceiling Evaluation
    const dayOfMonth = Math.max(1, nowDate.getUTCDate());
    const avgDailySpendUsd = Math.round((twilioAudit.mtdSpendUsd / dayOfMonth) * 100) / 100;
    const budgetExceeded =
      twilioAudit.mtdSpendUsd > monthlyBudgetUsd || avgDailySpendUsd > dailyBudgetUsd;

    const bleedDetected =
      Boolean(twilioAudit.bleedDetected) ||
      Boolean(cloudRunAudit.issues && cloudRunAudit.issues.length > 0);

    const healthy = !bleedDetected && !budgetExceeded;

    // 6. Persist Daily Cost Snapshot to Firestore (User Rule [3] safeUpsert, zero .set())
    const snapshot = {
      id: dateKey,
      dateKey,
      healthy,
      bleedDetected,
      budgetExceeded,
      mtdTwilioSpendUsd: twilioAudit.mtdSpendUsd,
      avgDailySpendUsd,
      dailyBudgetUsd,
      monthlyBudgetUsd,
      twilioBleedItems: twilioAudit.bleedItems || [],
      recordingStorageMinutes: twilioAudit.recordingStorageMinutes || 0,
      a2pCampaignOptimization: a2pAudit.findings || [],
      cloudRunCpuThrottlingEnabled: cloudRunAudit.cpuThrottlingEnabled,
      cloudRunIssues: cloudRunAudit.issues || [],
      purgedRecordingsCount: purgeResult.purgedCount || 0,
      auditedAt: nowDate.toISOString(),
      isDeleted: false
    };

    await resolvedStore.safeUpsertDoc('cost_guard_snapshots', dateKey, snapshot);
    await resolvedStore.safeUpsertDoc('swarm_events', `costguard_${dateKey}_${nowFn()}`, {
      eventType: bleedDetected || budgetExceeded ? 'COST_GUARD_BLEED_ALERT' : 'COST_GUARD_CLEAN',
      agent: 'CostGuard',
      details: {
        dateKey,
        mtdTwilioSpendUsd: twilioAudit.mtdSpendUsd,
        bleedCount: (twilioAudit.bleedItems || []).length,
        cloudRunIssuesCount: (cloudRunAudit.issues || []).length,
        a2pAnnualSavingsUsd: a2pAudit.totalAnnualSavingsUsd || 0,
        purgedRecordingsCount: purgeResult.purgedCount || 0
      },
      timestamp: nowDate.toISOString(),
      isDeleted: false
    });

    // 7. Alert OmniSwarm Command Center (`spaces/AAQACbeNsSM`) on ANY Bleed, Budget Overrun, or Savings Opportunity
    let chatDispatch = { dispatched: false };
    if (bleedDetected || budgetExceeded || a2pAudit.savingsOpportunityDetected) {
      const lines = [];
      for (const b of twilioAudit.bleedItems || []) {
        lines.push(`• 🚨 *Twilio Bleed (${b.bleedType}):* \`${b.usage} ${b.usageUnit || 'units'}\` ($${b.priceUsd}) — ${b.remediation}`);
      }
      for (const issue of cloudRunAudit.issues || []) {
        lines.push(`• 🔥 *GCP Cloud Run (${issue.code}):* ${issue.message}`);
      }
      for (const opt of a2pAudit.findings || []) {
        lines.push(`• 💡 *A2P 10DLC Savings:* ${opt.recommendation}`);
      }
      if (budgetExceeded) {
        lines.push(`• 💸 *Budget Alert:* MTD $${twilioAudit.mtdSpendUsd} (avg $${avgDailySpendUsd}/day) exceeds limit ($${dailyBudgetUsd}/day | $${monthlyBudgetUsd}/mo).`);
      }
      if (purgeResult.purgedCount > 0) {
        lines.push(`• 🧹 *Auto-Heal Purge:* Archived & purged \`${purgeResult.purgedCount}\` failover recording(s) to Google Drive.`);
      }

      if (typeof chatDispatcher === 'function') {
        chatDispatch = await chatDispatcher({
          targetSpace: OMNI_SWARM_SPACE,
          text:
            `💰 *COSTGUARD ZERO-TAX FINOPS ALERT (${dateKey})* ${MICHAEL_USER_MENTION}\n` +
            `• *MTD Twilio Spend:* \`$${twilioAudit.mtdSpendUsd}\` | *Zero-Tax Shield:* \`${healthy ? 'GREEN' : 'BLEED_DETECTED'}\`\n` +
            lines.join('\n')
        });
      }
    }

    return {
      ok: true,
      healthy,
      bleedDetected,
      budgetExceeded,
      snapshotId: dateKey,
      twilioAudit,
      a2pAudit,
      cloudRunAudit,
      purgeResult,
      snapshot,
      chatDispatch
    };
  }

  return {
    runCostGuardAudit,
    auditTwilioUsage: () => auditTwilioUsage({ accountSid, twilioAuth, httpFetch }),
    auditA2pCampaignFee: () => auditA2pCampaignFee({ twilioAuth, httpFetch, campaignOverride }),
    auditCloudRunConfig: () => auditCloudRunConfig({ cloudRunServiceConfig, gcpAccessToken, httpFetch }),
    purgeFailoverRecordingsToDrive: (opts = {}) =>
      purgeFailoverRecordingsToDrive({ accountSid, twilioAuth, httpFetch, driveUploader, ...opts })
  };
}

module.exports = {
  TWILIO_DRIVE_FOLDER_ID,
  A2P_CAMPAIGN_FEES_USD,
  BLEED_CATEGORY_RULES,
  auditTwilioUsage,
  auditA2pCampaignFee,
  auditCloudRunConfig,
  purgeFailoverRecordingsToDrive,
  createCostGuardAgent
};
