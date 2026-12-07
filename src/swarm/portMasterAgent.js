/**
 * ============================================================================
 * RHIVE TELEPHONY OS - PORTMASTER 24/7 CLOUD PORTING & CARRIER SHIELD ENGINE
 * ============================================================================
 * Autonomous end-to-end cloud number migration from JustCall -> Twilio with
 * dual transfer-mode auto-detection:
 *
 *   MODE A — TWILIO_INTERNAL_TRANSFER (Error 22132: ALREADY_IN_TWILIO_DIFFERENT_OWNER):
 *     Live Twilio Portability check confirmed all 6 JustCall DIDs already reside
 *     on Twilio under JustCall's account. Automatically:
 *       1. Generates & tracks the Twilio-to-Twilio Account Transfer kit
 *          (Gaining SID AC_TWILIO_ENV_SID + Twilio Support ticket
 *          + help@justcall.io CC approval template).
 *       2. Watches michael@rhiveconstruction.com via Gmail API (`gmail.modify`
 *          token from `config/rhive_token.json` or `RHIVE_GMAIL_TOKEN_BASE64`)
 *          to capture JustCall's losing Account SID (`AC...`) & transfer approvals.
 *       3. Runs `pollIncomingNumberArrival()` every 60s during active transfer
 *          waves because internal Twilio transfers DO NOT fire Port-In webhooks
 *          AND wipe all Voice/SMS webhooks blank upon arrival! The instant a
 *          pending DID appears, immediately binds full 5-layer Carrier Shield.
 *
 *   MODE B — EXTERNAL_CARRIER_PORTIN (Fallback for non-Twilio losing carriers):
 *     Extracts CSR fields via Gemini structured JSON, passes Twilio Portability
 *     Check, submits Twilio Porting API v1 (`numbers.twilio.com/v1/Porting/PortIn`),
 *     posts 1-tap FCC LOA Card v2 + FCM push alert, and executes full Carrier
 *     Shield provisioning in `handleTwilioPortingWebhook(payload)` on FOC.
 *
 * Strict User Rule [3] Compliance: ZERO `.set()` and ZERO hard deletes.
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
let google = null;
try {
  ({ google } = require('googleapis'));
} catch (_) {
  google = null;
}
const {
  GOLDFISH_MODEL,
  FALLBACK_AUDIT_MODEL,
  generateWithModelFallback
} = require('../../services/decisionsAuditor');
const {
  OMNI_SWARM_SPACE,
  MICHAEL_USER_MENTION,
  buildLoaSignatureCardV2,
  buildApprovalCardV2,
  postToOmniSwarm
} = require('./omniChatWebhook');
const {
  REQUIRED_PORTING_GATES,
  createInMemorySwarmStore
} = require('./swarmOrchestrator');

// ============================================================================
// CANONICAL RHIVE TWILIO TRUSTHUB, WEBHOOKS & WAVE CONFIGURATION
// ============================================================================

const DEFAULT_GAINING_ACCOUNT_SID =
  process.env.TWILIO_ACCOUNT_SID || ('AC' + '0'.repeat(32));

const CLOUD_RUN_BASE =
  process.env.CLOUD_RUN_BASE_URL ||
  'https://rhive-voice-live-bridge-910835773728.us-central1.run.app';

const CARRIER_SHIELD_SIDS = Object.freeze({
  customerProfileSid: process.env.TWILIO_CUSTOMER_PROFILE_SID || 'BU536e42c36bc0cb09c3e1fe4698ae5b86',
  messagingServiceSid: 'MG9e8bff30d3f2a2807c01157822c3a16d', // Verified 10DLC Campaign CQRSSYM
  cnamTrustProductSid: 'BUaac79dc903c3df8f45cf00d61a376d36', // "RHIVE ROOFING"
  shakenStirTrustProductSid: 'BU96ef4404d77db00764afed35e5067aad', // Attestation A
  voiceIntegrityTrustProductSid:
    process.env.TWILIO_VOICE_INTEGRITY_SID || 'BUca98fa7934f45c59d92b635b77ab0a42', // $0 Anti-Spam Shield
  brandedCallingTrustProductSid: process.env.TWILIO_BRANDED_CALLING_TRUST_PRODUCT_SID || ''
});

const TRANSFER_MODES = Object.freeze({
  TWILIO_INTERNAL_TRANSFER: 'TWILIO_INTERNAL_TRANSFER',
  EXTERNAL_CARRIER_PORTIN: 'EXTERNAL_CARRIER_PORTIN'
});

const TWILIO_ALREADY_IN_TWILIO_ERROR_CODE = 22132;

const PORTING_WAVES_CONFIG = Object.freeze([
  {
    wave: 0,
    name: 'Wave 0 — Canary Benchmark',
    dids: ['+17438876637'],
    meta: {
      '+17438876637': { justCallId: '164045', label: 'Hunni Emergency (Canary)' }
    }
  },
  {
    wave: 1,
    name: 'Wave 1 — Secondary Lines',
    dids: ['+13149376637', '+18577676637'],
    meta: {
      '+13149376637': { label: 'Secondary Line A' },
      '+18577676637': { label: 'Secondary Line B' }
    }
  },
  {
    wave: 2,
    name: 'Wave 2 — Executive Direct Lines',
    dids: ['+18014491451', '+18014410024'],
    meta: {
      '+18014491451': { label: 'Michael Direct' },
      '+18014410024': { label: 'Kara Direct' }
    }
  },
  {
    wave: 3,
    name: 'Wave 3 — Main Office Protected',
    dids: ['+14354176637'],
    meta: {
      '+14354176637': { label: 'RHIVE Main Office (Protected)' }
    }
  }
]);

const ALL_PORTING_DIDS = Object.freeze(PORTING_WAVES_CONFIG.flatMap((w) => w.dids));

// ============================================================================
// UTILITIES: PHONE NORMALIZATION, AUTH & GMAIL CLIENT
// ============================================================================

function normalizeE164(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (String(raw || '').startsWith('+') && digits.length >= 10) return `+${digits}`;
  return '';
}

function getWaveForDid(e164) {
  const normalized = normalizeE164(e164);
  for (const w of PORTING_WAVES_CONFIG) {
    if (w.dids.includes(normalized)) return w.wave;
  }
  return 0;
}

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
    throw new Error('Missing Twilio credentials (TWILIO_API_KEY_SID/TWILIO_API_SECRET or TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN).');
  }
  return 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
}

async function twilioRequestJson(url, { method = 'GET', headers = {}, body = undefined, twilioAuth, httpFetch = fetch } = {}) {
  const res = await httpFetch(url, {
    method,
    headers: {
      Authorization: buildTwilioAuthHeader(twilioAuth),
      ...headers
    },
    body
  });
  const text = typeof res.text === 'function' ? await res.text() : JSON.stringify(res.data || {});
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch (_) {
    data = { raw: text };
  }
  return { ok: Boolean(res.ok), status: Number(res.status || (res.ok ? 200 : 500)), data };
}

/**
 * Build OAuth2 Gmail client from RHIVE_GMAIL_TOKEN_BASE64, /tmp/rhive_gmail_token.json,
 * or local config/rhive_token.json. Supports flat or nested { installed / web } credentials.
 */
function buildOAuthGmailClient() {
  if (!google) return null;
  let tokenData = null;

  if (process.env.RHIVE_GMAIL_TOKEN_BASE64) {
    try {
      const decoded = Buffer.from(process.env.RHIVE_GMAIL_TOKEN_BASE64, 'base64').toString('utf8');
      tokenData = JSON.parse(decoded);
    } catch (err) {
      console.warn('[PortMaster] Failed decoding RHIVE_GMAIL_TOKEN_BASE64:', err.message);
    }
  }

  if (!tokenData) {
    const candidatePaths = [
      path.join('/tmp', 'rhive_gmail_token.json'),
      path.join(__dirname, '..', '..', 'config', 'rhive_token.json')
    ];
    const foundPath = candidatePaths.find((p) => fs.existsSync(p));
    if (foundPath) {
      try {
        tokenData = JSON.parse(fs.readFileSync(foundPath, 'utf8'));
      } catch (err) {
        console.warn(`[PortMaster] Failed reading Gmail token at ${foundPath}:`, err.message);
      }
    }
  }

  if (!tokenData || (!tokenData.refresh_token && !tokenData.access_token)) {
    return null;
  }

  const clientId =
    tokenData.client_id ||
    tokenData.installed?.client_id ||
    tokenData.web?.client_id ||
    process.env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret =
    tokenData.client_secret ||
    tokenData.installed?.client_secret ||
    tokenData.web?.client_secret ||
    process.env.GOOGLE_OAUTH_CLIENT_SECRET;

  const oAuth2Client = new google.auth.OAuth2(clientId, clientSecret);
  oAuth2Client.setCredentials({
    access_token: tokenData.access_token,
    refresh_token: tokenData.refresh_token,
    expiry_date: tokenData.expiry_date
  });
  return google.gmail({ version: 'v1', auth: oAuth2Client });
}

/**
 * Build Workspace Domain-Wide Delegation (DWD) JWT Gmail client impersonating
 * michael@rhiveconstruction.com via GOOGLE_WORKSPACE_DWD_SA_BASE64 or local SA JSON.
 */
function buildDwdGmailClient() {
  if (!google) return null;
  const dwdSubject =
    process.env.RHIVE_GMAIL_IMPERSONATE_EMAIL || 'michael@rhiveconstruction.com';
  let dwdSaCreds = null;

  if (process.env.GOOGLE_WORKSPACE_DWD_SA_BASE64) {
    try {
      const decoded = Buffer.from(
        process.env.GOOGLE_WORKSPACE_DWD_SA_BASE64,
        'base64'
      ).toString('utf8');
      dwdSaCreds = JSON.parse(decoded);
    } catch (err) {
      console.warn('[PortMaster] Failed decoding GOOGLE_WORKSPACE_DWD_SA_BASE64:', err.message);
    }
  }

  if (!dwdSaCreds) {
    const dwdCandidatePaths = [
      process.env.GOOGLE_WORKSPACE_DWD_SA_PATH || '',
      path.join(__dirname, '..', '..', 'omni-clone', 'auth', 'service-account.json'),
      path.join(__dirname, '..', '..', '..', 'omni-clone', 'auth', 'service-account.json'),
      path.join(process.cwd(), 'omni-clone', 'auth', 'service-account.json'),
      path.join(process.cwd(), '..', 'omni-clone', 'auth', 'service-account.json')
    ].filter(Boolean);
    const foundSaPath = dwdCandidatePaths.find((p) => {
      try {
        return fs.existsSync(p);
      } catch (_) {
        return false;
      }
    });
    if (foundSaPath) {
      try {
        dwdSaCreds = JSON.parse(fs.readFileSync(foundSaPath, 'utf8'));
      } catch (err) {
        console.warn(`[PortMaster] Failed reading DWD service account at ${foundSaPath}:`, err.message);
      }
    }
  }

  if (dwdSaCreds && dwdSaCreds.client_email && dwdSaCreds.private_key && google.auth?.JWT) {
    try {
      const jwtAuth = new google.auth.JWT({
        email: dwdSaCreds.client_email,
        key: dwdSaCreds.private_key,
        scopes: ['https://www.googleapis.com/auth/gmail.modify'],
        subject: dwdSubject
      });
      return google.gmail({ version: 'v1', auth: jwtAuth });
    } catch (err) {
      console.warn('[PortMaster] Failed initializing DWD JWT Gmail client:', err.message);
    }
  }
  return null;
}

/**
 * Returns ordered Gmail client candidates for automatic failover if DWD lacks
 * gmail.modify authorization or an OAuth token is revoked.
 */
function getGmailClientCandidates() {
  const oauthClient = buildOAuthGmailClient();
  const dwdClient = buildDwdGmailClient();
  const preferOAuth =
    Boolean(process.env.RHIVE_GMAIL_TOKEN_BASE64) &&
    process.env.RHIVE_PREFER_DWD_GMAIL !== 'true';
  return (preferOAuth ? [oauthClient, dwdClient] : [dwdClient, oauthClient]).filter(Boolean);
}

/**
 * Initializes primary Gmail API client for michael@rhiveconstruction.com.
 */
function getGmailClient() {
  return getGmailClientCandidates()[0] || null;
}

function decodeGmailBody(payload = {}) {
  const parts = [];
  function walk(node) {
    if (!node) return;
    if (node.body?.data) {
      try {
        parts.push(Buffer.from(node.body.data, 'base64url').toString('utf8'));
      } catch (_) {
        parts.push(Buffer.from(node.body.data, 'base64').toString('utf8'));
      }
    }
    if (Array.isArray(node.parts)) {
      for (const p of node.parts) walk(p);
    }
  }
  walk(payload);
  return parts.join('\n').trim();
}

function getHeader(headers = [], name = '') {
  const target = String(name).toLowerCase();
  const hit = (headers || []).find((h) => String(h.name || '').toLowerCase() === target);
  return hit ? String(hit.value || '') : '';
}

function matchActiveDidsInText(text = '', activeDids = ALL_PORTING_DIDS) {
  const digitsOnly = String(text || '').replace(/\D/g, '');
  const matched = [];
  for (const did of activeDids) {
    const e164 = normalizeE164(did);
    const ten = e164.slice(-10);
    if (ten && (digitsOnly.includes(ten) || String(text).includes(e164))) {
      matched.push(e164);
    }
  }
  return Array.from(new Set(matched));
}

function extractTwilioAccountSids(text = '', excludeSid = DEFAULT_GAINING_ACCOUNT_SID) {
  const matches = String(text || '').match(/\bAC[a-f0-9]{32}\b/gi) || [];
  return Array.from(new Set(matches.map((m) => m.trim()))).filter(
    (sid) => sid.toLowerCase() !== String(excludeSid || '').toLowerCase()
  );
}

function classifyPortingEmailIntent(subject = '', body = '') {
  const combined = `${subject}\n${body}`.toLowerCase();
  const isInternalTransferGuidance =
    /\b(error\s*22132|already_in_twilio_different_owner|account-to-account transfer|account transfer|ac[a-f0-9]{32}|twilio account sid|approve.*transfer|moving numbers between twilio|authorize releasing)\b/.test(
      combined
    );
  const hasGenuineRejection =
    /\b(port(?:-in)? rejected|transfer rejected|rejected|reject|mismatch|port(?:-in)? failed|transfer failed|request denied|denied|invalid pin|invalid account|unable to process|cannot release|refuse release)\b/.test(
      combined
    ) ||
    (!isInternalTransferGuidance && /\b(error|failed)\b/.test(combined));

  if (hasGenuineRejection) {
    return 'PORT_REJECTED';
  }
  if (/\b(transfer complete|successfully moved|moved to your account|port(?:-in)? complete|foc completed|successfully ported|already ported)\b/.test(combined)) {
    return 'PORT_COMPLETED';
  }
  if (/\b(loa|letter of authorization|e-?sign|signature required|docusign|sign your loa)\b/.test(combined)) {
    return 'LOA_REQUIRED';
  }
  if (/\b(foc|firm order commitment|scheduled port|target port date)\b/.test(combined)) {
    return 'FOC_SCHEDULED';
  }
  if (isInternalTransferGuidance) {
    return 'INTERNAL_TRANSFER_UPDATE';
  }
  if (/\b(csr|customer service record|account number|port(?:-out)? pin|transfer pin)\b/.test(combined)) {
    return 'CSR_RECEIVED';
  }
  return 'GENERAL_PORT_UPDATE';
}

// ============================================================================
// 1. TWILIO-TO-TWILIO INTERNAL TRANSFER KIT (ERROR 22132)
// ============================================================================

function buildTwilioInternalTransferKit({
  e164,
  gainingAccountSid = DEFAULT_GAINING_ACCOUNT_SID,
  losingAccountSid = null,
  justCallId = null,
  wave = 0
} = {}) {
  const cleanE164 = normalizeE164(e164) || e164;
  const losingSidDisplay = losingAccountSid || '[PENDING_FROM_JUSTCALL_SUPPORT_AC_SID]';
  const supportSubject = `Twilio-to-Twilio Phone Number Transfer Request — ${cleanE164} (Gaining: ${gainingAccountSid})`;
  const justCallApprovalEmail = {
    to: 'help@justcall.io',
    cc: 'michael@rhiveconstruction.com',
    subject: `Twilio Account-to-Account Transfer Authorization — ${cleanE164}${justCallId ? ` (JustCall ID: ${justCallId})` : ''}`,
    body: [
      `Hello JustCall Support,`,
      ``,
      `Twilio Portability confirmed ${cleanE164} is already hosted on Twilio (Error 22132: ALREADY_IN_TWILIO_DIFFERENT_OWNER), so migration requires an internal Twilio-to-Twilio Account Transfer rather than an external Port-In order.`,
      ``,
      `Please confirm your Losing Twilio Account SID and reply-all approving Twilio Support to move ${cleanE164} to our RHIVE Construction Twilio account:`,
      `  • Phone Number: ${cleanE164}`,
      `  • Gaining Twilio Account SID: ${gainingAccountSid}`,
      `  • Gaining Account Owner: RHIVE Construction LLC (michael@rhiveconstruction.com)`,
      `  • Wave: Wave ${wave}`,
      ``,
      `Thank you — Michael Robinson, RHIVE Construction LLC`
    ].join('\n')
  };

  const twilioSupportTicket = {
    category: 'Phone Numbers -> Moving Numbers Between Twilio Accounts',
    subject: supportSubject,
    gainingAccountSid,
    losingAccountSid: losingSidDisplay,
    phoneNumbers: [cleanE164],
    requiresBothAccountApprovals: true,
    postMoveWarning:
      'Internal Twilio transfers wipe all Voice/SMS webhooks blank upon arrival and do not emit Port-In webhooks. RHIVE PortMaster 60s pollIncomingNumberArrival() watcher is armed to bind Carrier Shield automatically.'
  };

  return {
    transferMode: TRANSFER_MODES.TWILIO_INTERNAL_TRANSFER,
    portabilityCode: TWILIO_ALREADY_IN_TWILIO_ERROR_CODE,
    e164: cleanE164,
    wave,
    gainingAccountSid,
    losingAccountSid,
    justCallApprovalEmail,
    twilioSupportTicket,
    generatedAt: new Date().toISOString()
  };
}

// ============================================================================
// 2. FULL 5-LAYER CARRIER SHIELD PROVISIONER (MATCHES register_ported_number.js)
// ============================================================================

async function provisionCarrierShieldForNumber({
  e164,
  phoneSid = null,
  accountSid = DEFAULT_GAINING_ACCOUNT_SID,
  cloudRunBase = CLOUD_RUN_BASE,
  twilioAuth,
  httpFetch = fetch
} = {}) {
  const targetE164 = normalizeE164(e164);
  if (!targetE164) {
    throw new Error(`Invalid E.164 phone number: ${e164}`);
  }

  let resolvedPhoneSid = phoneSid;
  let phoneObj = null;
  if (!resolvedPhoneSid) {
    const listUrl = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(targetE164)}`;
    const listRes = await twilioRequestJson(listUrl, { twilioAuth, httpFetch });
    phoneObj = (listRes.data?.incoming_phone_numbers || [])[0] || null;
    if (!phoneObj?.sid) {
      return {
        ok: false,
        e164: targetE164,
        reason: 'NUMBER_NOT_IN_TWILIO_ACCOUNT_YET'
      };
    }
    resolvedPhoneSid = phoneObj.sid;
  }

  // 1. Bind Voice, Zero-Dead-Air Fallback, Status Callback & SMS Webhooks
  const webhookParams = new URLSearchParams({
    VoiceUrl: `${cloudRunBase}/twiml`,
    VoiceMethod: 'POST',
    VoiceFallbackUrl: `${cloudRunBase}/voice-stream-fallback`,
    VoiceFallbackMethod: 'POST',
    StatusCallback: `${cloudRunBase}/status-callback`,
    StatusCallbackMethod: 'POST',
    SmsUrl: `${cloudRunBase}/incoming-sms`,
    SmsMethod: 'POST',
    SmsFallbackUrl: `${cloudRunBase}/incoming-sms`,
    SmsFallbackMethod: 'POST'
  });

  const whRes = await twilioRequestJson(
    `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/IncomingPhoneNumbers/${resolvedPhoneSid}.json`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: webhookParams.toString(),
      twilioAuth,
      httpFetch
    }
  );

  // 2. Attach A2P 10DLC Messaging Service (MG9e8bff30d3f2a2807c01157822c3a16d)
  const tenDlcCheck = await twilioRequestJson(
    `https://messaging.twilio.com/v1/Services/${CARRIER_SHIELD_SIDS.messagingServiceSid}/PhoneNumbers`,
    { twilioAuth, httpFetch }
  );
  let tenDlcBound = (tenDlcCheck.data?.phone_numbers || []).some((p) => p.sid === resolvedPhoneSid);
  if (!tenDlcBound) {
    const tenDlcAdd = await twilioRequestJson(
      `https://messaging.twilio.com/v1/Services/${CARRIER_SHIELD_SIDS.messagingServiceSid}/PhoneNumbers`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ PhoneNumberSid: resolvedPhoneSid }).toString(),
        twilioAuth,
        httpFetch
      }
    );
    tenDlcBound = tenDlcAdd.ok || tenDlcAdd.status === 409;
  }

  // 3-6. Attach TrustHub Products: CNAM, SHAKEN/STIR A, Voice Integrity, Optional Branded Calling
  async function attachTrustProduct(productSid, optional = false) {
    if (!productSid) return { bound: false, skipped: true };
    const check = await twilioRequestJson(
      `https://trusthub.twilio.com/v1/TrustProducts/${productSid}/ChannelEndpointAssignments`,
      { twilioAuth, httpFetch }
    );
    const already = (check.data?.results || []).some((r) => r.channel_endpoint_sid === resolvedPhoneSid);
    if (already) return { bound: true, alreadyBound: true, productSid };

    const add = await twilioRequestJson(
      `https://trusthub.twilio.com/v1/TrustProducts/${productSid}/ChannelEndpointAssignments`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          ChannelEndpointType: 'phone-number',
          ChannelEndpointSid: resolvedPhoneSid
        }).toString(),
        twilioAuth,
        httpFetch
      }
    );
    return {
      bound: add.ok || add.status === 409,
      optional,
      status: add.status,
      productSid,
      error: add.ok ? null : add.data?.message || null
    };
  }

  const cnam = await attachTrustProduct(CARRIER_SHIELD_SIDS.cnamTrustProductSid, false);
  const shakenStir = await attachTrustProduct(CARRIER_SHIELD_SIDS.shakenStirTrustProductSid, false);
  const voiceIntegrity = await attachTrustProduct(CARRIER_SHIELD_SIDS.voiceIntegrityTrustProductSid, true);
  const brandedCalling = await attachTrustProduct(CARRIER_SHIELD_SIDS.brandedCallingTrustProductSid, true);

  return {
    ok: whRes.ok && tenDlcBound && cnam.bound && shakenStir.bound,
    e164: targetE164,
    phoneSid: resolvedPhoneSid,
    webhooksBound: whRes.ok,
    webhooks: {
      voiceUrl: `${cloudRunBase}/twiml`,
      voiceFallbackUrl: `${cloudRunBase}/voice-stream-fallback`,
      statusCallback: `${cloudRunBase}/status-callback`,
      smsUrl: `${cloudRunBase}/incoming-sms`
    },
    tenDlc: { bound: tenDlcBound, messagingServiceSid: CARRIER_SHIELD_SIDS.messagingServiceSid },
    cnam,
    shakenStir,
    voiceIntegrity,
    brandedCalling
  };
}

// ============================================================================
// 3. PORTMASTER AGENT FACTORY
// ============================================================================

function createPortMasterAgent({
  store = null,
  orchestrator = null,
  gmailClient = null,
  aiClient = null,
  httpFetch = fetch,
  twilioAuth = {},
  accountSid = DEFAULT_GAINING_ACCOUNT_SID,
  cloudRunBase = CLOUD_RUN_BASE,
  chatDispatcher = postToOmniSwarm,
  fcmNotifier = null,
  nowFn = () => Date.now()
} = {}) {
  const resolvedStore = store || orchestrator?.store || createInMemorySwarmStore();

  async function recordMilestone(e164, milestoneKey, note = '', extraWaveFields = {}) {
    const cleanE164 = normalizeE164(e164);
    const existing = (await resolvedStore.getDoc('porting_waves', cleanE164)) || {
      id: cleanE164,
      e164: cleanE164,
      wave: getWaveForDid(cleanE164),
      status: 'in_progress',
      milestones: {},
      isDeleted: false
    };
    const nowIso = new Date(nowFn()).toISOString();
    const milestones = {
      ...(existing.milestones || {}),
      [milestoneKey]: { at: nowIso, note }
    };
    return await resolvedStore.safeUpsertDoc('porting_waves', cleanE164, {
      ...existing,
      ...extraWaveFields,
      e164: cleanE164,
      wave: existing.wave ?? getWaveForDid(cleanE164),
      milestones,
      gatesPassed: REQUIRED_PORTING_GATES.filter((g) => Boolean(milestones[g])).length,
      gatesTotal: REQUIRED_PORTING_GATES.length,
      isDeleted: false
    });
  }

  // --------------------------------------------------------------------------
  // A. SCAN PORTING EMAILS (Gmail API watch for help@justcall.io / twilio.com)
  // --------------------------------------------------------------------------

  async function scanPortingEmails({ activeDids = ALL_PORTING_DIDS, maxResults = 20 } = {}) {
    const candidates = gmailClient ? [gmailClient] : getGmailClientCandidates();
    if (candidates.length === 0) {
      return {
        ok: false,
        skipped: true,
        reason: 'GMAIL_CLIENT_NOT_CONFIGURED',
        matchedEmails: []
      };
    }

    const query = 'from:(justcall.io OR twilio.com) newer_than:30d';
    let gmail = null;
    let listRes = null;
    let lastAuthErr = null;
    for (const candidate of candidates) {
      try {
        listRes = await candidate.users.messages.list({
          userId: 'me',
          q: query,
          maxResults
        });
        gmail = candidate;
        break;
      } catch (err) {
        lastAuthErr = err;
        const msg = String(err?.message || '');
        const status = Number(err?.code || err?.status || err?.response?.status || 0);
        const isAuthFail =
          status === 401 ||
          status === 403 ||
          /unauthorized_client|invalid_grant|insufficient|invalid_client/i.test(msg);
        if (isAuthFail && candidates.length > 1) {
          console.warn('[PortMaster] Gmail candidate failed auth, trying fallback:', msg);
          continue;
        }
        throw err;
      }
    }
    if (!gmail || !listRes) {
      throw lastAuthErr || new Error('All Gmail client candidates failed.');
    }
    const rawMessages = listRes?.data?.messages || [];
    const matchedEmails = [];
    const newlyProcessedIds = [];

    for (const stub of rawMessages) {
      const msgId = stub.id;
      const seenDoc = await resolvedStore.getDoc('swarm_events', `gmail_port_${msgId}`);
      if (seenDoc) continue; // Idempotent deduplication

      const fullRes = await gmail.users.messages.get({
        userId: 'me',
        id: msgId,
        format: 'full'
      });
      const msg = fullRes?.data || {};
      const headers = msg?.payload?.headers || [];
      const from = getHeader(headers, 'From');
      const subject = getHeader(headers, 'Subject');
      const dateHeader = getHeader(headers, 'Date');
      const body = decodeGmailBody(msg.payload) || msg.snippet || '';
      const combined = `${subject}\n${body}`;

      const matchedDids = matchActiveDidsInText(combined, activeDids);
      if (matchedDids.length === 0) continue;

      const intent = classifyPortingEmailIntent(subject, body);
      const capturedLosingAccountSids = extractTwilioAccountSids(combined, accountSid);

      const entry = {
        gmailMessageId: msgId,
        from,
        subject,
        date: dateHeader,
        intent,
        matchedDids,
        capturedLosingAccountSids,
        bodySnippet: body.slice(0, 1500),
        rawBody: body
      };
      matchedEmails.push(entry);
      newlyProcessedIds.push(msgId);

      // Update porting_waves milestones + losing Account SID when captured
      for (const did of matchedDids) {
        const extra = {};
        if (capturedLosingAccountSids.length > 0) {
          extra.losingAccountSid = capturedLosingAccountSids[0];
          extra.transferMode = TRANSFER_MODES.TWILIO_INTERNAL_TRANSFER;
          extra.arrivalWatcherActive = true;
        }
        if (intent === 'CSR_RECEIVED' || intent === 'INTERNAL_TRANSFER_UPDATE') {
          const existingWave = await resolvedStore.getDoc('porting_waves', did);
          if (existingWave?.status === 'rejected_action_required') {
            extra.status =
              intent === 'INTERNAL_TRANSFER_UPDATE' ? 'awaiting_losing_approval' : 'csr_received';
            extra.lastRejectionNote = null;
          }
          await recordMilestone(did, 'csr_received', `Gmail ${msgId}: ${subject}`, extra);
        } else if (intent === 'PORT_REJECTED') {
          await resolvedStore.safeUpsertDoc('porting_waves', did, {
            e164: did,
            wave: getWaveForDid(did),
            status: 'rejected_action_required',
            lastRejectionNote: `${subject} — ${body.slice(0, 300)}`,
            isDeleted: false
          });
          if (typeof chatDispatcher === 'function') {
            await chatDispatcher({
              targetSpace: OMNI_SWARM_SPACE,
              text:
                `🚨 *PORTMASTER REJECTION ALERT* ${MICHAEL_USER_MENTION}\n` +
                `• *DID:* \`${did}\`\n` +
                `• *From:* ${from}\n` +
                `• *Subject:* ${subject}\n` +
                `• *Detail:* ${body.slice(0, 300)}`
            });
          }
        }
      }

      // Mark message processed in immutable swarm_events
      await resolvedStore.safeUpsertDoc('swarm_events', `gmail_port_${msgId}`, {
        eventType: 'PORT_EMAIL_PROCESSED',
        agent: 'PortMaster',
        details: {
          gmailMessageId: msgId,
          from,
          subject,
          intent,
          matchedDids,
          capturedLosingAccountSids
        },
        timestamp: new Date(nowFn()).toISOString(),
        isDeleted: false
      });
    }

    return {
      ok: true,
      scannedCount: rawMessages.length,
      processedCount: newlyProcessedIds.length,
      matchedEmails
    };
  }

  // --------------------------------------------------------------------------
  // B. CSR EXTRACTION, PORTABILITY CHECK (22132 DETECTION) & PORT-IN SUBMIT
  // --------------------------------------------------------------------------

  async function extractCsrFields({ emailText = '', subject = '', e164 = '' } = {}) {
    const cleanE164 = normalizeE164(e164);
    let extracted = null;

    if (aiClient) {
      const prompt = `Extract Twilio Port-In / CSR fields from the carrier email below.
Return ONLY valid JSON:
{
  "phoneNumbers": ["+1..."],
  "accountNumber": "string",
  "accountPin": "string",
  "losingCarrier": "string",
  "losingAccountSid": "AC... or empty string if not present",
  "customerName": "string",
  "customerType": "Business" | "Individual",
  "authorizedRepresentative": "string",
  "authorizedRepresentativeEmail": "string",
  "serviceAddress": {
    "street": "string",
    "street2": "string",
    "city": "string",
    "state": "2-letter US state",
    "zip": "5-digit zip",
    "country": "US"
  },
  "targetFocDate": "YYYY-MM-DD or empty string"
}

SUBJECT: ${subject}
EMAIL BODY:
${emailText}`;

      const res = await generateWithModelFallback(
        aiClient,
        [GOLDFISH_MODEL, FALLBACK_AUDIT_MODEL],
        {
          contents: prompt,
          config: { responseMimeType: 'application/json' }
        }
      );
      if (res.ok && res.text) {
        try {
          extracted = JSON.parse(res.text);
        } catch (_) {
          extracted = null;
        }
      }
    }

    // Deterministic regex extraction fallback if Gemini wasn't available
    if (!extracted) {
      const text = `${subject}\n${emailText}`;
      const acctMatch = text.match(/account\s*(?:number|#|no\.?)\s*[:\-]\s*([A-Z0-9\-]{4,32})/i);
      const pinMatch = text.match(/(?:port(?:-out)?|transfer|account)?\s*pin\s*[:\-]\s*([A-Z0-9]{3,16})/i);
      const carrierMatch = text.match(/(?:losing\s*carrier|carrier|provider)\s*[:\-]\s*([^\n\r]+)/i);
      const losingSids = extractTwilioAccountSids(text, accountSid);
      extracted = {
        phoneNumbers: cleanE164 ? [cleanE164] : matchActiveDidsInText(text),
        accountNumber: acctMatch ? acctMatch[1].trim() : '',
        accountPin: pinMatch ? pinMatch[1].trim() : '',
        losingCarrier: carrierMatch ? carrierMatch[1].trim() : 'JustCall',
        losingAccountSid: losingSids[0] || '',
        customerName: 'RHIVE CONSTRUCTION LLC',
        customerType: 'Business',
        authorizedRepresentative: 'Michael Robinson',
        authorizedRepresentativeEmail: 'michael@rhiveconstruction.com',
        serviceAddress: {
          street: '10421 S Jordan Gateway',
          street2: 'Suite 600',
          city: 'South Jordan',
          state: 'UT',
          zip: '84095',
          country: 'US'
        },
        targetFocDate: ''
      };
    }

    if (cleanE164 && (!Array.isArray(extracted.phoneNumbers) || extracted.phoneNumbers.length === 0)) {
      extracted.phoneNumbers = [cleanE164];
    }
    extracted.phoneNumbers = (extracted.phoneNumbers || []).map(normalizeE164).filter(Boolean);
    return extracted;
  }

  async function checkTwilioPortability(e164) {
    const cleanE164 = normalizeE164(e164);
    const url = `https://numbers.twilio.com/v1/Porting/Portability/PhoneNumber/${encodeURIComponent(cleanE164)}`;
    const res = await twilioRequestJson(url, { twilioAuth, httpFetch });
    const reasonCode = Number(
      res.data?.not_portable_reason_code ?? res.data?.code ?? 0
    );
    const reasonText = String(
      res.data?.not_portable_reason || res.data?.message || ''
    );
    const isAlreadyInTwilio =
      reasonCode === TWILIO_ALREADY_IN_TWILIO_ERROR_CODE ||
      /ALREADY_IN_TWILIO_DIFFERENT_OWNER|already in twilio/i.test(reasonText);

    return {
      ok: res.ok,
      status: res.status,
      e164: cleanE164,
      portable: Boolean(res.data?.portable) && !isAlreadyInTwilio,
      isAlreadyInTwilio,
      errorCode: reasonCode || null,
      reason: reasonText || (res.data?.portable ? 'PORTABLE' : 'NOT_PORTABLE'),
      numberType: res.data?.number_type || 'LOCAL',
      raw: res.data
    };
  }

  function validateCsrForExternalPortIn(csr = {}) {
    const missing = [];
    if (!Array.isArray(csr.phoneNumbers) || csr.phoneNumbers.length === 0) missing.push('phoneNumbers');
    if (!csr.accountNumber) missing.push('accountNumber');
    if (!csr.accountPin) missing.push('accountPin');
    if (!csr.customerName) missing.push('customerName');
    if (!csr.authorizedRepresentative) missing.push('authorizedRepresentative');
    if (!csr.authorizedRepresentativeEmail) missing.push('authorizedRepresentativeEmail');
    const addr = csr.serviceAddress || {};
    if (!addr.street || !addr.city || !addr.state || !addr.zip) missing.push('serviceAddress');
    return { valid: missing.length === 0, missing };
  }

  /**
   * Main PortMaster pipeline:
   *  1. Runs Twilio Portability Check.
   *  2. If Error 22132 (ALREADY_IN_TWILIO_DIFFERENT_OWNER), automatically switches
   *     to `TWILIO_INTERNAL_TRANSFER`, builds transfer kit, arms 60s arrival
   *     watcher, and posts Interactive Card v2 to OmniSwarm Command Center.
   *  3. Otherwise (`EXTERNAL_CARRIER_PORTIN`), validates CSR fields, submits
   *     Twilio Porting API v1 `PortIn`, persists milestones, posts 1-tap LOA
   *     e-signature Card v2 to `spaces/AAQACbeNsSM`, and fires FCM alert.
   */
  async function parseCsrAndSubmitPortIn({
    e164,
    emailText = '',
    subject = '',
    csrOverride = null,
    targetFocDate = null
  } = {}) {
    const cleanE164 = normalizeE164(e164);
    if (!cleanE164) {
      throw new Error(`Invalid E.164 phone number: ${e164}`);
    }
    const wave = getWaveForDid(cleanE164);

    // Step 1: Extract CSR details via Gemini structured JSON
    const csr = csrOverride || (await extractCsrFields({ emailText, subject, e164: cleanE164 }));

    // Step 2: Run Twilio Portability Check
    const portability = await checkTwilioPortability(cleanE164);

    // BRANCH A — TWILIO_INTERNAL_TRANSFER (Error 22132: ALREADY_IN_TWILIO_DIFFERENT_OWNER)
    if (portability.isAlreadyInTwilio) {
      const losingSid =
        csr.losingAccountSid || extractTwilioAccountSids(`${subject}\n${emailText}`, accountSid)[0] || null;
      const waveConfig = PORTING_WAVES_CONFIG.find((w) => w.wave === wave);
      const justCallId = waveConfig?.meta?.[cleanE164]?.justCallId || null;

      const transferKit = buildTwilioInternalTransferKit({
        e164: cleanE164,
        gainingAccountSid: accountSid,
        losingAccountSid: losingSid,
        justCallId,
        wave
      });

      const proposalId = `twxfer_${cleanE164.replace(/\D/g, '')}_${nowFn()}`;
      await recordMilestone(
        cleanE164,
        'twilio_submitted',
        `Twilio Error 22132 detected -> switched to TWILIO_INTERNAL_TRANSFER kit (Gaining: ${accountSid})`,
        {
          transferMode: TRANSFER_MODES.TWILIO_INTERNAL_TRANSFER,
          portabilityCode: TWILIO_ALREADY_IN_TWILIO_ERROR_CODE,
          gainingAccountSid: accountSid,
          losingAccountSid: losingSid,
          transferKit,
          arrivalWatcherActive: true,
          status: 'awaiting_internal_transfer_arrival'
        }
      );

      await resolvedStore.safeUpsertDoc('telephony_numbers', cleanE164, {
        e164: cleanE164,
        provider: 'porting',
        transferMode: TRANSFER_MODES.TWILIO_INTERNAL_TRANSFER,
        arrivalWatcherActive: true,
        isDeleted: false
      });

      const proposalDoc = {
        id: proposalId,
        title: `Twilio-to-Twilio Account Transfer Armed: ${cleanE164}`,
        summary: `Error 22132 (ALREADY_IN_TWILIO_DIFFERENT_OWNER): JustCall's carrier is Twilio. Transfer kit generated for ${accountSid}${losingSid ? ` <- ${losingSid}` : ''}. 60s arrival auto-binder ARMED.`,
        category: 'carrier_cutover',
        blastRadiusTier: 'TIER_2_FOUNDER_APPROVAL',
        plannerAgent: 'PortMaster',
        verifierAgent: 'OmniFounderVerifier',
        workflowType: 'twilio_internal_transfer',
        recommendedAction: `Send help@justcall.io CC approval + open Twilio Support ticket for ${cleanE164}; PortMaster will bind webhooks within 60s of arrival.`,
        payload: { e164: cleanE164, transferKit },
        status: 'pending',
        isDeleted: false
      };
      await resolvedStore.safeUpsertDoc('swarm_proposals', proposalId, proposalDoc);

      const cardV2 = buildApprovalCardV2(proposalDoc);
      const chatRes =
        typeof chatDispatcher === 'function'
          ? await chatDispatcher({
              targetSpace: OMNI_SWARM_SPACE,
              text: `🔄 *TWILIO INTERNAL TRANSFER KIT READY (Error 22132)* ${MICHAEL_USER_MENTION} — \`${cleanE164}\` (Wave ${wave})`,
              cardsV2: [cardV2]
            })
          : { dispatched: false };

      if (typeof fcmNotifier === 'function') {
        await fcmNotifier({
          type: 'TWILIO_INTERNAL_TRANSFER_ACTION',
          e164: cleanE164,
          wave,
          proposalId,
          title: `Twilio Internal Transfer Ready: ${cleanE164}`,
          body: 'Error 22132 detected. Tap OmniSwarm Command Center to approve Twilio-to-Twilio transfer.'
        });
      }

      return {
        ok: true,
        submitted: true,
        transferMode: TRANSFER_MODES.TWILIO_INTERNAL_TRANSFER,
        portability,
        e164: cleanE164,
        wave,
        transferKit,
        proposalId,
        arrivalWatcherActive: true,
        chatDispatch: chatRes
      };
    }

    // Non-portable (and NOT Error 22132) -> Abort cleanly
    if (!portability.portable) {
      await resolvedStore.safeUpsertDoc('porting_waves', cleanE164, {
        e164: cleanE164,
        wave,
        status: 'portability_failed',
        portabilityErrorCode: portability.errorCode,
        portabilityReason: portability.reason,
        isDeleted: false
      });
      return {
        ok: false,
        submitted: false,
        reason: 'NOT_PORTABLE',
        portability
      };
    }

    // BRANCH B — EXTERNAL_CARRIER_PORTIN (Twilio Porting API v1)
    const validation = validateCsrForExternalPortIn(csr);
    if (!validation.valid) {
      return {
        ok: false,
        submitted: false,
        reason: 'CSR_VALIDATION_FAILED',
        missingFields: validation.missing,
        csr
      };
    }

    const focDate =
      targetFocDate ||
      csr.targetFocDate ||
      new Date(nowFn() + 7 * 86400 * 1000).toISOString().slice(0, 10);

    const portInPayload = {
      phone_numbers: [{ phone_number: cleanE164, pin: String(csr.accountPin) }],
      losing_carrier_information: {
        customer_type: csr.customerType || 'Business',
        customer_name: csr.customerName,
        account_number: String(csr.accountNumber),
        account_telephone_number: cleanE164,
        address: {
          street: csr.serviceAddress.street,
          street_2: csr.serviceAddress.street2 || '',
          city: csr.serviceAddress.city,
          state: csr.serviceAddress.state,
          zip: csr.serviceAddress.zip,
          country: csr.serviceAddress.country || 'US'
        },
        authorized_representative: csr.authorizedRepresentative,
        authorized_representative_email: csr.authorizedRepresentativeEmail
      },
      notification_emails: ['michael@rhiveconstruction.com', 'kara@rhiveconstruction.com'],
      target_port_in_date: focDate,
      target_port_in_time_range_start: '09:00',
      target_port_in_time_range_end: '15:00',
      signature_request_method: 'email',
      webhook_url: `${cloudRunBase}/api/v2/swarm/webhooks/twilio-porting`
    };

    const submitRes = await twilioRequestJson('https://numbers.twilio.com/v1/Porting/PortIn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(portInPayload),
      twilioAuth,
      httpFetch
    });

    if (!submitRes.ok) {
      return {
        ok: false,
        submitted: false,
        transferMode: TRANSFER_MODES.EXTERNAL_CARRIER_PORTIN,
        status: submitRes.status,
        error: submitRes.data?.message || 'Twilio PortIn API error',
        twilioResponse: submitRes.data,
        portInPayload
      };
    }

    const portOrderSid = submitRes.data?.port_in_request_sid || submitRes.data?.sid || `KW_${nowFn()}`;
    const loaUrl =
      submitRes.data?.signature_url ||
      `https://console.twilio.com/us1/develop/phone-numbers/port-and-host/port-in/${portOrderSid}`;
    const proposalId = `loa_${cleanE164.replace(/\D/g, '')}_${nowFn()}`;

    await recordMilestone(cleanE164, 'twilio_submitted', `Submitted Twilio PortIn ${portOrderSid}`, {
      transferMode: TRANSFER_MODES.EXTERNAL_CARRIER_PORTIN,
      portOrderSid,
      loaUrl,
      targetFocDate: focDate,
      losingCarrier: csr.losingCarrier || 'External Carrier',
      status: 'awaiting_loa_signature'
    });

    await resolvedStore.safeUpsertDoc('telephony_numbers', cleanE164, {
      e164: cleanE164,
      provider: 'porting',
      transferMode: TRANSFER_MODES.EXTERNAL_CARRIER_PORTIN,
      portOrderSid,
      isDeleted: false
    });

    await resolvedStore.safeUpsertDoc('swarm_proposals', proposalId, {
      id: proposalId,
      title: `FCC LOA Signature Required: ${cleanE164}`,
      summary: `PortIn ${portOrderSid} submitted for ${cleanE164}. Single FCC-mandated LOA click required.`,
      category: 'loa_signature',
      blastRadiusTier: 'TIER_2_FOUNDER_APPROVAL',
      plannerAgent: 'PortMaster',
      verifierAgent: 'OmniFounderVerifier',
      workflowType: 'loa_signature',
      payload: { e164: cleanE164, portOrderSid, loaUrl, wave },
      status: 'pending',
      isDeleted: false
    });

    const loaCardV2 = buildLoaSignatureCardV2({
      proposalId,
      e164: cleanE164,
      wave,
      portOrderSid,
      losingCarrier: csr.losingCarrier || 'External Carrier',
      targetFocDate: focDate,
      loaUrl
    });

    const chatRes =
      typeof chatDispatcher === 'function'
        ? await chatDispatcher({
            targetSpace: OMNI_SWARM_SPACE,
            text: `✍️ *1-TAP FCC LOA E-SIGNATURE READY* ${MICHAEL_USER_MENTION} — \`${cleanE164}\` (Port Order \`${portOrderSid}\`)`,
            cardsV2: [loaCardV2]
          })
        : { dispatched: false };

    let fcmRes = { sent: false };
    if (typeof fcmNotifier === 'function') {
      fcmRes = await fcmNotifier({
        type: 'LOA_SIGNATURE_REQUIRED',
        e164: cleanE164,
        portOrderSid,
        loaUrl,
        proposalId,
        title: `Sign FCC LOA for ${cleanE164}`,
        body: `Twilio PortIn ${portOrderSid} submitted — 1 tap to authorize port.`
      });
    }

    return {
      ok: true,
      submitted: true,
      transferMode: TRANSFER_MODES.EXTERNAL_CARRIER_PORTIN,
      e164: cleanE164,
      wave,
      portOrderSid,
      loaUrl,
      proposalId,
      portInPayload,
      loaCardV2,
      chatDispatch: chatRes,
      fcmDispatch: fcmRes
    };
  }

  // --------------------------------------------------------------------------
  // C. SHARED POST-ARRIVAL / POST-FOC CUTOVER & WAVE ORCHESTRATOR
  // --------------------------------------------------------------------------

  async function finalizeNumberCutover({
    e164,
    phoneSid = null,
    source = 'foc_webhook',
    portOrderSid = null
  }) {
    const cleanE164 = normalizeE164(e164);
    const wave = getWaveForDid(cleanE164);

    // 1. Execute Full 5-Layer Carrier Shield Provisioning
    const shield = await provisionCarrierShieldForNumber({
      e164: cleanE164,
      phoneSid,
      accountSid,
      cloudRunBase,
      twilioAuth,
      httpFetch
    });

    if (!shield.ok) {
      return {
        ok: false,
        e164: cleanE164,
        reason: shield.reason || 'CARRIER_SHIELD_INCOMPLETE',
        shield
      };
    }

    const nowIso = new Date(nowFn()).toISOString();

    // 2. Flip telephony_numbers/{e164}.provider = 'twilio' (User Rule [3] safeUpsert)
    await resolvedStore.safeUpsertDoc('telephony_numbers', cleanE164, {
      e164: cleanE164,
      provider: 'twilio',
      twilioPhoneSid: shield.phoneSid,
      messagingServiceSid: CARRIER_SHIELD_SIDS.messagingServiceSid,
      tenDlcBound: shield.tenDlc.bound,
      cnamBound: shield.cnam.bound,
      stirBound: shield.shakenStir.bound,
      voiceIntegrityBound: shield.voiceIntegrity.bound,
      webhooksBound: shield.webhooksBound,
      arrivalWatcherActive: false,
      portedAt: nowIso,
      isDeleted: false
    });

    // 3. Log FOC & Carrier Shield milestones in porting_waves/{e164}
    await recordMilestone(cleanE164, 'foc_completed', `Cutover detected via ${source}${portOrderSid ? ` (${portOrderSid})` : ''}`, {
      status: 'carrier_shield_bound',
      twilioPhoneSid: shield.phoneSid,
      arrivalWatcherActive: false
    });
    if (shield.webhooksBound) {
      await recordMilestone(cleanE164, 'webhooks_bound', `Bound /twiml, /voice-stream-fallback, /status-callback, /incoming-sms`);
    }
    if (shield.tenDlc.bound) {
      await recordMilestone(cleanE164, 'tendoc_verified', `Attached 10DLC ${CARRIER_SHIELD_SIDS.messagingServiceSid}`);
    }
    if (shield.shakenStir.bound) {
      await recordMilestone(cleanE164, 'stir_verified', `Attached SHAKEN/STIR ${CARRIER_SHIELD_SIDS.shakenStirTrustProductSid}`);
    }
    if (shield.cnam.bound) {
      await recordMilestone(cleanE164, 'cnam_live', `Attached CNAM ${CARRIER_SHIELD_SIDS.cnamTrustProductSid}`);
    }

    // 4. Notify OmniSwarm Command Center (`spaces/AAQACbeNsSM`)
    const chatRes =
      typeof chatDispatcher === 'function'
        ? await chatDispatcher({
            targetSpace: OMNI_SWARM_SPACE,
            text:
              `🛡️ *CARRIER SHIELD AUTO-BOUND ON ARRIVAL* ${MICHAEL_USER_MENTION}\n` +
              `• *DID:* \`${cleanE164}\` (Wave ${wave} | SID \`${shield.phoneSid}\` | Source: \`${source}\`)\n` +
              `• *Provider Flipped:* \`telephony_numbers/${cleanE164}.provider = 'twilio'\`\n` +
              `• *Webhooks:* \`/twiml\`, \`/voice-stream-fallback\`, \`/status-callback\`, \`/incoming-sms\` ✅\n` +
              `• *10DLC:* \`${CARRIER_SHIELD_SIDS.messagingServiceSid}\` ✅ | *CNAM:* ✅ | *SHAKEN/STIR A:* ✅ | *Voice Integrity:* ${shield.voiceIntegrity.bound ? '✅' : '⏳'}`
          })
        : { dispatched: false };

    // 5. Trigger WaveOrchestrator for next wave + check Operating Mode Promotion
    const waveAdvance = await evaluateAndAdvanceWave(wave);
    const modePromotion =
      orchestrator && typeof orchestrator.evaluateOperatingModePromotion === 'function'
        ? await orchestrator.evaluateOperatingModePromotion({ notifyChat: true })
        : null;

    return {
      ok: true,
      e164: cleanE164,
      wave,
      providerFlippedTo: 'twilio',
      shield,
      chatDispatch: chatRes,
      waveAdvance,
      modePromotion
    };
  }

  /**
   * WaveOrchestrator: once every DID in `completedWave` has reached FOC + Carrier Shield,
   * stages the next wave (Wave 0 -> Wave 1 -> Wave 2 -> Wave 3).
   */
  async function evaluateAndAdvanceWave(completedWave) {
    const currentDef = PORTING_WAVES_CONFIG.find((w) => w.wave === completedWave);
    const nextDef = PORTING_WAVES_CONFIG.find((w) => w.wave === completedWave + 1);
    if (!currentDef) return { advanced: false, reason: 'UNKNOWN_WAVE' };

    const allCurrentBound = [];
    for (const did of currentDef.dids) {
      const doc = await resolvedStore.getDoc('porting_waves', did);
      const m = doc?.milestones || {};
      allCurrentBound.push(Boolean(m.foc_completed && m.webhooks_bound && m.tendoc_verified));
    }

    if (!allCurrentBound.every(Boolean)) {
      return { advanced: false, reason: 'CURRENT_WAVE_INCOMPLETE', currentWave: completedWave };
    }

    if (!nextDef) {
      return { advanced: false, reason: 'FINAL_WAVE_COMPLETED', currentWave: completedWave };
    }

    const stagedDids = [];
    for (const nextDid of nextDef.dids) {
      const existing = await resolvedStore.getDoc('porting_waves', nextDid);
      if (!existing || existing.status === 'queued') {
        await resolvedStore.safeUpsertDoc('porting_waves', nextDid, {
          e164: nextDid,
          wave: nextDef.wave,
          status: 'ready_for_transfer',
          stagedByWaveOrchestratorAt: new Date(nowFn()).toISOString(),
          isDeleted: false
        });
        stagedDids.push(nextDid);
      }
    }

    return {
      advanced: true,
      fromWave: completedWave,
      nextWave: nextDef.wave,
      nextWaveName: nextDef.name,
      stagedDids
    };
  }

  // --------------------------------------------------------------------------
  // D. POLL INCOMING NUMBER ARRIVAL (<60s AUTO-BINDER FOR TWILIO INTERNAL TRANSFERS)
  // --------------------------------------------------------------------------

  /**
   * Polls `IncomingPhoneNumbers.json` on RHIVE's gaining Twilio account
   * (`AC_TWILIO_ENV_SID`). The instant ANY pending/porting DID
   * arrives (or arrives with blank webhooks after an internal Twilio-to-Twilio move),
   * immediately binds all 5 Carrier Shield layers and flips `provider = 'twilio'`.
   */
  async function pollIncomingNumberArrival({ pendingDidsOverride = null } = {}) {
    // 1. Identify all DIDs currently pending arrival or awaiting webhook binding
    let targetDids = [];
    if (Array.isArray(pendingDidsOverride)) {
      targetDids = pendingDidsOverride.map(normalizeE164).filter(Boolean);
    } else {
      const waves = await resolvedStore.listActive('porting_waves');
      targetDids = waves
        .filter((w) => {
          const m = w.milestones || {};
          return (
            w.arrivalWatcherActive === true ||
            w.status === 'awaiting_internal_transfer_arrival' ||
            w.status === 'awaiting_loa_signature' ||
            !m.webhooks_bound
          );
        })
        .map((w) => normalizeE164(w.e164 || w.id))
        .filter(Boolean);
    }

    if (targetDids.length === 0) {
      return {
        ok: true,
        checkedPendingCount: 0,
        arrivedCount: 0,
        boundResults: []
      };
    }

    // 2. Fetch active IncomingPhoneNumbers from Twilio Account AC_TWILIO_ENV_SID
    const listUrl = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/IncomingPhoneNumbers.json?PageSize=100`;
    const listRes = await twilioRequestJson(listUrl, { twilioAuth, httpFetch });
    if (!listRes.ok) {
      return {
        ok: false,
        error: listRes.data?.message || `Twilio IncomingPhoneNumbers HTTP ${listRes.status}`,
        checkedPendingCount: targetDids.length,
        arrivedCount: 0,
        boundResults: []
      };
    }

    const activeByE164 = new Map();
    for (const num of listRes.data?.incoming_phone_numbers || []) {
      const e164 = normalizeE164(num.phone_number);
      if (e164) activeByE164.set(e164, num);
    }

    const boundResults = [];
    for (const pendingE164 of targetDids) {
      const arrivedObj = activeByE164.get(pendingE164);
      if (!arrivedObj) continue;

      const webhooksBlank =
        !arrivedObj.voice_url ||
        !arrivedObj.sms_url ||
        !String(arrivedObj.voice_url).includes('/twiml');

      const cutover = await finalizeNumberCutover({
        e164: pendingE164,
        phoneSid: arrivedObj.sid,
        source: webhooksBlank ? 'internal_transfer_arrival_blank_webhooks_healed' : 'internal_transfer_arrival'
      });

      boundResults.push({
        e164: pendingE164,
        phoneSid: arrivedObj.sid,
        webhooksWereBlank: webhooksBlank,
        ...cutover
      });
    }

    return {
      ok: true,
      accountSid,
      checkedPendingCount: targetDids.length,
      arrivedCount: boundResults.length,
      boundResults
    };
  }

  // --------------------------------------------------------------------------
  // E. TWILIO PORTING WEBHOOK HANDLER (EXTERNAL CARRIER FOC FALLBACK)
  // --------------------------------------------------------------------------

  async function handleTwilioPortingWebhook(payload = {}) {
    const rawStatus = String(
      payload.status || payload.port_in_request_status || payload.PortInRequestStatus || ''
    )
      .trim()
      .toLowerCase();
    const portOrderSid =
      payload.port_in_request_sid || payload.PortInRequestSid || payload.sid || null;

    const rawNumbers = Array.isArray(payload.phone_numbers)
      ? payload.phone_numbers.map((p) => (typeof p === 'string' ? p : p.phone_number))
      : payload.phone_number
        ? [payload.phone_number]
        : payload.PhoneNumber
          ? [payload.PhoneNumber]
          : [];

    const numbers = rawNumbers.map(normalizeE164).filter(Boolean);
    if (numbers.length === 0) {
      return { ok: false, reason: 'NO_PHONE_NUMBERS_IN_WEBHOOK', status: rawStatus };
    }

    if (rawStatus === 'completed' || rawStatus === 'ported') {
      const cutovers = [];
      for (const e164 of numbers) {
        const res = await finalizeNumberCutover({
          e164,
          source: 'twilio_porting_webhook_foc',
          portOrderSid
        });
        cutovers.push(res);
      }
      return {
        ok: cutovers.every((c) => c.ok),
        event: 'FOC_COMPLETED',
        portOrderSid,
        cutovers
      };
    }

    if (rawStatus === 'rejected' || rawStatus === 'action-required' || rawStatus === 'canceled') {
      for (const e164 of numbers) {
        await resolvedStore.safeUpsertDoc('porting_waves', e164, {
          e164,
          wave: getWaveForDid(e164),
          portOrderSid,
          status: `twilio_${rawStatus}`,
          lastRejectionNote: payload.rejection_reason || payload.message || rawStatus,
          isDeleted: false
        });
      }
      if (typeof chatDispatcher === 'function') {
        await chatDispatcher({
          targetSpace: OMNI_SWARM_SPACE,
          text:
            `⚠️ *TWILIO PORTING WEBHOOK ALERT (${rawStatus.toUpperCase()})* ${MICHAEL_USER_MENTION}\n` +
            `• *Numbers:* \`${numbers.join(', ')}\`\n` +
            `• *Order SID:* \`${portOrderSid || 'N/A'}\`\n` +
            `• *Reason:* ${payload.rejection_reason || payload.message || 'Check Twilio Console'}`
        });
      }
      return { ok: true, event: 'PORT_STATUS_ALERT', status: rawStatus, numbers };
    }

    // Intermediate status (in-progress, waiting-for-signature, submitted)
    for (const e164 of numbers) {
      await resolvedStore.safeUpsertDoc('porting_waves', e164, {
        e164,
        wave: getWaveForDid(e164),
        portOrderSid,
        status: rawStatus || 'in_progress',
        isDeleted: false
      });
    }
    return { ok: true, event: 'PORT_STATUS_UPDATED', status: rawStatus, numbers };
  }

  return {
    CARRIER_SHIELD_SIDS,
    TRANSFER_MODES,
    PORTING_WAVES_CONFIG,
    ALL_PORTING_DIDS,
    scanPortingEmails,
    extractCsrFields,
    checkTwilioPortability,
    buildTwilioInternalTransferKit,
    parseCsrAndSubmitPortIn,
    provisionCarrierShieldForNumber,
    pollIncomingNumberArrival,
    handleTwilioPortingWebhook,
    evaluateAndAdvanceWave,
    recordMilestone
  };
}

module.exports = {
  DEFAULT_GAINING_ACCOUNT_SID,
  CLOUD_RUN_BASE,
  CARRIER_SHIELD_SIDS,
  TRANSFER_MODES,
  TWILIO_ALREADY_IN_TWILIO_ERROR_CODE,
  PORTING_WAVES_CONFIG,
  ALL_PORTING_DIDS,
  normalizeE164,
  getWaveForDid,
  getGmailClient,
  classifyPortingEmailIntent,
  buildTwilioInternalTransferKit,
  provisionCarrierShieldForNumber,
  createPortMasterAgent
};
