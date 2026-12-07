/**
 * ============================================================================
 * RHIVE SOVEREIGN TELEPHONY OS — DYNAMIC PER-DID CARRIER ROUTER
 * ============================================================================
 * ARCHITECTURE:
 * - Reads per-DID carrier metadata from Firestore `telephony_numbers/{e164}`
 *   with a 15-second in-memory TTL cache + explicit cache invalidation.
 * - Twilio-First Sovereign Dispatch:
 *     * When `provider === 'twilio'`, dispatches SMS EXCLUSIVELY through
 *       Twilio A2P 10DLC Messaging Service `MG9e8bff30d3f2a2807c01157822c3a16d`
 *       (Verified Campaign CQRSSYM).
 * - Zero-Hardcoded-Secret JustCall Transitional Fallback:
 *     * ONLY falls back to JustCall v2.1 API when `provider !== 'twilio'` AND
 *       both `process.env.JUSTCALL_API_KEY` and `process.env.JUSTCALL_API_SECRET`
 *       are explicitly configured. ZERO hardcoded credentials anywhere.
 * - Pluggable `CarrierAdapter` interface so Telnyx (or future SIP/SMS carriers)
 *   can drop in without modifying callers.
 * - Logs every SMS to Firestore via `db/firestore.js` with `isDeleted: false`
 *   (strict User Rule [3]: NEVER `.set()`, NEVER hard delete).
 * ============================================================================
 */

let _defaultFirestore = undefined;
function getDefaultFirestore() {
  if (_defaultFirestore !== undefined) return _defaultFirestore;
  try {
    _defaultFirestore = require('../../db/firestore');
  } catch (_) {
    _defaultFirestore = null;
  }
  return _defaultFirestore;
}

const TWILIO_MESSAGING_SERVICE_SID =
  process.env.TWILIO_MESSAGING_SERVICE_SID || 'MG9e8bff30d3f2a2807c01157822c3a16d';
const TWILIO_A2P_CAMPAIGN_ID = process.env.TWILIO_A2P_CAMPAIGN_ID || 'CQRSSYM';
const DID_CACHE_TTL_MS = 15 * 1000;

/**
 * Fallback defaults ONLY used when `telephony_numbers/{e164}` has not yet been
 * seeded in Firestore. Firestore documents always take precedence.
 */
const DEFAULT_DID_PROVIDERS = Object.freeze({
  '+18398676637': 'twilio', // Live Twilio Sovereign Honey Line
  '+18017833317': 'twilio', // Direct Twilio Utah 801 Line
  '+17438876637': 'justcall', // Wave 0 Canary (until FOC switches Firestore doc -> twilio)
  '+13149376637': 'justcall', // Wave 1
  '+18577676637': 'justcall', // Wave 1
  '+18014491451': 'justcall', // Wave 2 (Michael Work)
  '+18014410024': 'justcall', // Wave 2 (Kara Work)
  '+14354176637': 'justcall'  // Wave 3 (Main Office)
});

/**
 * Normalize a North American or E.164 phone number into canonical `+<digits>` format.
 * Returns empty string if input contains no digits.
 */
function normalizeE164(rawPhone) {
  if (!rawPhone) return '';
  const str = String(rawPhone).trim();
  if (str.startsWith('SIM_')) return str;
  const digits = str.replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return `+${digits}`;
}

/**
 * Abstract base interface for pluggable telephony carriers (Twilio, JustCall, Telnyx, etc.).
 * Drop-in adapters extend `CarrierAdapter` and implement `sendSms(params)`.
 */
class CarrierAdapter {
  constructor(name, options = {}) {
    if (!name || typeof name !== 'string') {
      throw new Error('CarrierAdapter requires a non-empty carrier name');
    }
    this.name = name.toLowerCase();
    this.options = options;
  }

  /**
   * Validate required runtime credentials/configuration.
   * @returns {{ valid: boolean, missing: string[], reason?: string }}
   */
  validateConfig() {
    return { valid: true, missing: [] };
  }

  /**
   * Dispatch an outbound SMS message.
   * @param {{ from: string, to: string, body: string, messagingServiceSid?: string, mediaUrls?: string[], statusCallback?: string, metadata?: object }} params
   * @returns {Promise<{ success: boolean, provider: string, messageSid: string|null, status: string, raw?: any, error?: string, code?: string }>}
   */
  async sendSms(_params) {
    throw new Error(`CarrierAdapter(${this.name}).sendSms() must be implemented by subclass`);
  }

  /**
   * Optional voice initiation hook for future multi-carrier SIP/PSTN adapters (e.g., Telnyx).
   */
  async initiateCall(_params) {
    throw new Error(`CarrierAdapter(${this.name}).initiateCall() is not implemented`);
  }
}

/**
 * Twilio Sovereign Carrier Adapter (A2P 10DLC Messaging Service MG9e8bff30d3f2a2807c01157822c3a16d).
 */
class TwilioCarrierAdapter extends CarrierAdapter {
  constructor({ env = process.env, fetchImpl = global.fetch } = {}) {
    super('twilio');
    this.env = env;
    this.fetchImpl = fetchImpl;
  }

  _getCredentials() {
    const accountSid = String(this.env.TWILIO_ACCOUNT_SID || '').trim();
    const apiKeySid = String(this.env.TWILIO_API_KEY_SID || '').trim();
    const apiSecret = String(this.env.TWILIO_API_SECRET || '').trim();
    const authToken = String(this.env.TWILIO_AUTH_TOKEN || '').trim();

    if (accountSid && apiKeySid && apiSecret) {
      return { accountSid, username: apiKeySid, password: apiSecret };
    }
    if (accountSid && authToken) {
      return { accountSid, username: accountSid, password: authToken };
    }
    return { accountSid, username: '', password: '' };
  }

  validateConfig() {
    const creds = this._getCredentials();
    const missing = [];
    if (!creds.accountSid) missing.push('TWILIO_ACCOUNT_SID');
    if (!creds.username || !creds.password) {
      missing.push('TWILIO_API_KEY_SID/TWILIO_API_SECRET (or TWILIO_AUTH_TOKEN)');
    }
    return {
      valid: missing.length === 0,
      missing,
      reason: missing.length ? `Missing Twilio credentials: ${missing.join(', ')}` : undefined
    };
  }

  async sendSms({ from, to, body, messagingServiceSid, mediaUrls = [], statusCallback } = {}) {
    const check = this.validateConfig();
    if (!check.valid) {
      return {
        success: false,
        provider: 'twilio',
        messageSid: null,
        status: 'failed',
        code: 'TWILIO_CREDENTIALS_MISSING',
        error: check.reason
      };
    }

    const creds = this._getCredentials();
    const serviceSid =
      messagingServiceSid ||
      this.env.TWILIO_MESSAGING_SERVICE_SID ||
      TWILIO_MESSAGING_SERVICE_SID;

    const params = new URLSearchParams({
      MessagingServiceSid: serviceSid,
      To: to,
      Body: String(body || '')
    });
    if (from) params.set('From', from);
    if (statusCallback) params.set('StatusCallback', statusCallback);
    if (Array.isArray(mediaUrls)) {
      for (const mediaUrl of mediaUrls) {
        if (mediaUrl) params.append('MediaUrl', mediaUrl);
      }
    }

    const authHeader =
      'Basic ' + Buffer.from(`${creds.username}:${creds.password}`).toString('base64');
    const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(creds.accountSid)}/Messages.json`;

    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: params.toString()
    });

    const rawText = await res.text();
    let data = {};
    try {
      data = JSON.parse(rawText);
    } catch (_) {
      data = { raw: rawText };
    }

    if (!res.ok) {
      return {
        success: false,
        provider: 'twilio',
        messagingServiceSid: serviceSid,
        campaignId: TWILIO_A2P_CAMPAIGN_ID,
        messageSid: data.sid || null,
        status: 'failed',
        httpStatus: res.status,
        code: data.code ? String(data.code) : `HTTP_${res.status}`,
        error: data.message || `Twilio SMS dispatch failed (HTTP ${res.status})`,
        raw: data
      };
    }

    return {
      success: true,
      provider: 'twilio',
      messagingServiceSid: data.messaging_service_sid || serviceSid,
      campaignId: TWILIO_A2P_CAMPAIGN_ID,
      messageSid: data.sid || null,
      status: data.status || 'queued',
      httpStatus: res.status,
      raw: data
    };
  }
}

/**
 * JustCall Transitional Fallback Carrier Adapter (v2.1 API).
 * Strictly requires explicit JUSTCALL_API_KEY and JUSTCALL_API_SECRET env vars.
 * Contains ZERO hardcoded credentials.
 */
class JustCallCarrierAdapter extends CarrierAdapter {
  constructor({ env = process.env, fetchImpl = global.fetch } = {}) {
    super('justcall');
    this.env = env;
    this.fetchImpl = fetchImpl;
  }

  _getCredentials() {
    const apiKey = String(this.env.JUSTCALL_API_KEY || '').trim();
    const apiSecret = String(this.env.JUSTCALL_API_SECRET || '').trim();
    return { apiKey, apiSecret };
  }

  validateConfig() {
    const { apiKey, apiSecret } = this._getCredentials();
    const missing = [];
    if (!apiKey) missing.push('JUSTCALL_API_KEY');
    if (!apiSecret) missing.push('JUSTCALL_API_SECRET');
    return {
      valid: missing.length === 0,
      missing,
      reason: missing.length
        ? `JustCall fallback disabled: missing ${missing.join(' and ')}`
        : undefined
    };
  }

  async sendSms({ from, to, body } = {}) {
    const check = this.validateConfig();
    if (!check.valid) {
      return {
        success: false,
        provider: 'justcall',
        messageSid: null,
        status: 'failed',
        code: 'JUSTCALL_CREDENTIALS_MISSING',
        error: check.reason
      };
    }

    const { apiKey, apiSecret } = this._getCredentials();
    let cleanBody = String(body || '');
    if (cleanBody.length > 1550) {
      cleanBody = cleanBody.substring(0, 1520) + '...';
    }

    const res = await this.fetchImpl('https://api.justcall.io/v2.1/texts/new', {
      method: 'POST',
      headers: {
        Authorization: `${apiKey}:${apiSecret}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        justcall_number: from,
        contact_number: to,
        body: cleanBody
      })
    });

    const rawText = await res.text();
    let data = {};
    try {
      data = JSON.parse(rawText);
    } catch (_) {
      data = { raw: rawText };
    }

    const statusLower = String(data.status || data.data?.status || '').toLowerCase();
    const extractedId =
      data.id ||
      data.data?.id ||
      (Array.isArray(data.data) ? data.data[0]?.id : null) ||
      null;
    const okStatus =
      res.ok &&
      !data.error &&
      statusLower !== 'error' &&
      statusLower !== 'failed';

    if (!okStatus) {
      return {
        success: false,
        provider: 'justcall',
        messageSid: extractedId ? String(extractedId) : null,
        status: 'failed',
        httpStatus: res.status,
        code: `HTTP_${res.status}`,
        error: data.message || data.error || `JustCall v2.1 SMS failed (HTTP ${res.status})`,
        raw: data
      };
    }

    return {
      success: true,
      provider: 'justcall',
      messageSid: extractedId ? String(extractedId) : null,
      status: data.status || 'sent',
      httpStatus: res.status,
      raw: data
    };
  }
}

/**
 * Drop-in Telnyx Carrier Adapter (ready for future SIP/SMS migration with zero caller changes).
 */
class TelnyxCarrierAdapter extends CarrierAdapter {
  constructor({ env = process.env, fetchImpl = global.fetch } = {}) {
    super('telnyx');
    this.env = env;
    this.fetchImpl = fetchImpl;
  }

  validateConfig() {
    const apiKey = String(this.env.TELNYX_API_KEY || '').trim();
    const missing = [];
    if (!apiKey) missing.push('TELNYX_API_KEY');
    return {
      valid: missing.length === 0,
      missing,
      reason: missing.length ? `Missing Telnyx credentials: ${missing.join(', ')}` : undefined
    };
  }

  async sendSms({ from, to, body, messagingProfileId, mediaUrls = [] } = {}) {
    const check = this.validateConfig();
    if (!check.valid) {
      return {
        success: false,
        provider: 'telnyx',
        messageSid: null,
        status: 'failed',
        code: 'TELNYX_CREDENTIALS_MISSING',
        error: check.reason
      };
    }

    const apiKey = String(this.env.TELNYX_API_KEY || '').trim();
    const payload = {
      from,
      to,
      text: String(body || '')
    };
    const profileId = messagingProfileId || this.env.TELNYX_MESSAGING_PROFILE_ID;
    if (profileId) payload.messaging_profile_id = profileId;
    if (Array.isArray(mediaUrls) && mediaUrls.length > 0) payload.media_urls = mediaUrls;

    const res = await this.fetchImpl('https://api.telnyx.com/v2/messages', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    const rawText = await res.text();
    let data = {};
    try {
      data = JSON.parse(rawText);
    } catch (_) {
      data = { raw: rawText };
    }

    if (!res.ok) {
      return {
        success: false,
        provider: 'telnyx',
        messageSid: null,
        status: 'failed',
        httpStatus: res.status,
        code: `HTTP_${res.status}`,
        error: data?.errors?.[0]?.detail || `Telnyx SMS failed (HTTP ${res.status})`,
        raw: data
      };
    }

    return {
      success: true,
      provider: 'telnyx',
      messageSid: data?.data?.id || null,
      status: data?.data?.to?.[0]?.status || 'queued',
      httpStatus: res.status,
      raw: data
    };
  }
}

/**
 * Factory for an isolated or shared Carrier Router instance (supports full DI for tests).
 */
function createCarrierRouter({
  firestore = null,
  env = process.env,
  fetchImpl = global.fetch,
  ttlMs = DID_CACHE_TTL_MS,
  nowFn = () => Date.now(),
  adapters = null
} = {}) {
  const resolveFirestore = () => firestore || getDefaultFirestore();
  const didCache = new Map(); // e164 -> { record, expiresAt }
  const adapterRegistry = new Map();

  const defaultAdapters = [
    new TwilioCarrierAdapter({ env, fetchImpl }),
    new JustCallCarrierAdapter({ env, fetchImpl }),
    new TelnyxCarrierAdapter({ env, fetchImpl })
  ];
  for (const adapter of defaultAdapters) {
    adapterRegistry.set(adapter.name, adapter);
  }
  if (adapters) {
    const list = Array.isArray(adapters) ? adapters : Object.values(adapters);
    for (const adapter of list) {
      registerAdapter(adapter);
    }
  }

  function registerAdapter(adapter) {
    if (!adapter || typeof adapter.sendSms !== 'function' || !adapter.name) {
      throw new Error('registerAdapter requires a CarrierAdapter instance with name and sendSms()');
    }
    adapterRegistry.set(String(adapter.name).toLowerCase(), adapter);
    return adapter;
  }

  function getAdapter(providerName) {
    return adapterRegistry.get(String(providerName || '').toLowerCase()) || null;
  }

  /**
   * Explicitly invalidate one DID cache entry or the entire DID cache.
   */
  function invalidateDidCache(rawE164 = null) {
    if (!rawE164) {
      didCache.clear();
      return;
    }
    const e164 = normalizeE164(rawE164);
    didCache.delete(e164);
    didCache.delete(String(rawE164));
  }

  /**
   * Resolve carrier provider & metadata for a DID from `telephony_numbers/{e164}`
   * with a 15-second TTL cache.
   */
  async function resolveDidProvider(rawFromE164, { bypassCache = false } = {}) {
    const e164 = normalizeE164(rawFromE164);
    if (!e164) {
      return {
        e164: '',
        provider: 'twilio',
        source: 'default_empty',
        messagingServiceSid: TWILIO_MESSAGING_SERVICE_SID,
        didDoc: null
      };
    }

    const now = nowFn();
    if (!bypassCache) {
      const cached = didCache.get(e164);
      if (cached && cached.expiresAt > now) {
        return { ...cached.record, cacheHit: true };
      }
    }

    let didDoc = null;
    try {
      const fsMod = resolveFirestore();
      const db = fsMod && typeof fsMod.initFirestore === 'function' ? fsMod.initFirestore() : null;
      if (db) {
        const snap = await db.collection('telephony_numbers').doc(e164).get();
        if (snap && snap.exists) {
          const data = snap.data() || {};
          if (data.isDeleted !== true) {
            didDoc = data;
          }
        }
      }
    } catch (err) {
      console.warn(`[CarrierRouter] Firestore lookup warning for ${e164}:`, err.message);
    }

    let provider;
    let source;
    if (didDoc && didDoc.provider) {
      provider = String(didDoc.provider).trim().toLowerCase();
      source = 'firestore';
    } else if (Object.prototype.hasOwnProperty.call(DEFAULT_DID_PROVIDERS, e164)) {
      provider = DEFAULT_DID_PROVIDERS[e164];
      source = 'default_map';
    } else {
      provider = 'twilio';
      source = 'default_sovereign';
    }

    const record = {
      e164,
      provider,
      source,
      routingPolicy: didDoc?.routingPolicy || 'honey_first',
      messagingServiceSid:
        didDoc?.messagingServiceSid ||
        env.TWILIO_MESSAGING_SERVICE_SID ||
        TWILIO_MESSAGING_SERVICE_SID,
      didDoc,
      resolvedAt: new Date(now).toISOString()
    };

    didCache.set(e164, { record, expiresAt: now + ttlMs });
    return { ...record, cacheHit: false };
  }

  /**
   * Persist SMS audit log to Firestore (`sms_logs` via `smsRepository`, plus
   * `sms_messages` via `createDocument` / `safeUpsert`, strictly `isDeleted: false`).
   */
  async function logSmsToFirestore({
    from,
    to,
    body,
    status,
    direction = 'outbound',
    provider,
    messageSid = null,
    messagingServiceSid = null,
    error = null,
    metadata = {}
  }) {
    const results = { smsLogId: null, smsMessageId: null };
    const fsMod = resolveFirestore();
    if (!fsMod) return results;
    try {
      if (fsMod.smsRepository && typeof fsMod.smsRepository.recordSmsLog === 'function') {
        results.smsLogId = await fsMod.smsRepository.recordSmsLog({
          from,
          to,
          body,
          status,
          direction,
          provider,
          messageSid
        });
      }
    } catch (err) {
      console.warn('[CarrierRouter] smsRepository.recordSmsLog warning:', err.message);
    }

    try {
      if (typeof fsMod.createDocument === 'function') {
        const threadKey = `${normalizeE164(from)}__${normalizeE164(to)}`;
        const created = await fsMod.createDocument('sms_messages', null, {
          threadId: threadKey,
          from,
          to,
          body,
          status,
          direction,
          provider,
          messageSid,
          messagingServiceSid,
          campaignId: provider === 'twilio' ? TWILIO_A2P_CAMPAIGN_ID : null,
          error: error || null,
          metadata: metadata || {},
          isDeleted: false
        });
        results.smsMessageId = created?.id || null;

        if (typeof fsMod.safeUpsert === 'function') {
          await fsMod.safeUpsert(
            'sms_threads',
            threadKey,
            {
              didE164: normalizeE164(from),
              contactE164: normalizeE164(to),
              lastMessagePreview: String(body || '').slice(0, 160),
              lastDirection: direction,
              lastProvider: provider,
              lastStatus: status,
              lastMessageAt: new Date(nowFn()).toISOString(),
              isDeleted: false
            },
            {
              unreadCount: 0
            }
          );
        }
      }
    } catch (err) {
      console.warn('[CarrierRouter] sms_messages Firestore log warning:', err.message);
    }

    return results;
  }

  /**
   * Dispatch an SMS dynamically based on the sender DID's Firestore carrier record.
   *
   * Routing policy:
   * - `provider === 'twilio'` -> Twilio Messaging Service MG9e8bff30d3f2a2807c01157822c3a16d
   * - Custom registered adapter (e.g. `provider === 'telnyx'`) -> that adapter
   * - Any other `provider !== 'twilio'` (e.g. `'justcall'` or `'porting'`) ->
   *   JustCall v2.1 API ONLY when `JUSTCALL_API_KEY` + `JUSTCALL_API_SECRET` are explicitly set.
   */
  async function sendSms({
    from,
    to,
    body,
    mediaUrls = [],
    statusCallback = null,
    direction = 'outbound',
    bypassCache = false,
    metadata = {}
  } = {}) {
    const fromE164 = normalizeE164(from || env.TWILIO_PHONE_NUMBER || '+18398676637');
    const toE164 = normalizeE164(to);
    const textBody = String(body || '').trim();

    if (!toE164) {
      return {
        success: false,
        provider: null,
        from: fromE164,
        to: toE164,
        status: 'failed',
        code: 'INVALID_RECIPIENT',
        error: 'Recipient phone number (`to`) is required.'
      };
    }

    if (!textBody && (!Array.isArray(mediaUrls) || mediaUrls.length === 0)) {
      return {
        success: false,
        provider: null,
        from: fromE164,
        to: toE164,
        status: 'failed',
        code: 'EMPTY_BODY',
        error: 'SMS body or mediaUrls is required.'
      };
    }

    // Simulation guard for explicit SIM_* synthetic identifiers
    if (String(to || '').startsWith('SIM_')) {
      return {
        success: true,
        simulated: true,
        provider: 'simulated',
        from: fromE164,
        to: String(to),
        status: 'simulated_suppressed',
        messageSid: null
      };
    }

    const resolved = await resolveDidProvider(fromE164, { bypassCache });
    const declaredProvider = resolved.provider;

    // Determine effective carrier adapter
    let adapter;
    if (declaredProvider === 'twilio') {
      adapter = getAdapter('twilio');
    } else if (declaredProvider !== 'justcall' && declaredProvider !== 'porting' && getAdapter(declaredProvider)) {
      // Pluggable drop-in carrier (e.g. 'telnyx')
      adapter = getAdapter(declaredProvider);
    } else {
      // Transitional fallback ONLY when provider !== 'twilio'
      adapter = getAdapter('justcall');
    }

    if (!adapter) {
      const errResult = {
        success: false,
        provider: declaredProvider,
        from: fromE164,
        to: toE164,
        status: 'failed',
        code: 'ADAPTER_NOT_FOUND',
        error: `No carrier adapter registered for provider "${declaredProvider}"`
      };
      await logSmsToFirestore({
        from: fromE164,
        to: toE164,
        body: textBody,
        status: 'failed',
        direction,
        provider: declaredProvider,
        error: errResult.error,
        metadata
      });
      return errResult;
    }

    let dispatchResult;
    try {
      dispatchResult = await adapter.sendSms({
        from: fromE164,
        to: toE164,
        body: textBody,
        messagingServiceSid:
          adapter.name === 'twilio'
            ? resolved.messagingServiceSid || TWILIO_MESSAGING_SERVICE_SID
            : undefined,
        mediaUrls,
        statusCallback,
        metadata
      });
    } catch (err) {
      dispatchResult = {
        success: false,
        provider: adapter.name,
        messageSid: null,
        status: 'failed',
        code: 'TRANSPORT_ERROR',
        error: err.message
      };
    }

    const logIds = await logSmsToFirestore({
      from: fromE164,
      to: toE164,
      body: textBody,
      status: dispatchResult.status || (dispatchResult.success ? 'sent' : 'failed'),
      direction,
      provider: dispatchResult.provider || adapter.name,
      messageSid: dispatchResult.messageSid || null,
      messagingServiceSid: dispatchResult.messagingServiceSid || null,
      error: dispatchResult.error || null,
      metadata: {
        ...metadata,
        declaredProvider,
        didSource: resolved.source
      }
    });

    return {
      ...dispatchResult,
      from: fromE164,
      to: toE164,
      declaredProvider,
      didSource: resolved.source,
      firestoreLogId: logIds.smsLogId,
      firestoreMessageId: logIds.smsMessageId
    };
  }

  return {
    sendSms,
    resolveDidProvider,
    invalidateDidCache,
    registerAdapter,
    getAdapter,
    logSmsToFirestore
  };
}

const defaultRouter = createCarrierRouter();

module.exports = {
  // Canonical singleton exports
  sendSms: defaultRouter.sendSms,
  resolveDidProvider: defaultRouter.resolveDidProvider,
  invalidateDidCache: defaultRouter.invalidateDidCache,
  registerAdapter: defaultRouter.registerAdapter,
  getAdapter: defaultRouter.getAdapter,

  // Factory & pluggable carrier interfaces
  createCarrierRouter,
  CarrierAdapter,
  TwilioCarrierAdapter,
  JustCallCarrierAdapter,
  TelnyxCarrierAdapter,

  // Constants & utilities
  normalizeE164,
  TWILIO_MESSAGING_SERVICE_SID,
  TWILIO_A2P_CAMPAIGN_ID,
  DID_CACHE_TTL_MS,
  DEFAULT_DID_PROVIDERS
};
