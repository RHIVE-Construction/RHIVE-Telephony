/**
 * ============================================================================
 * RHIVE SOVEREIGN TELEPHONY OS — FIREBASE CLOUD MESSAGING (FCM HTTP v1) SERVICE
 * ============================================================================
 * ARCHITECTURE:
 * - Uses `google-auth-library` (GoogleAuth ADC / Service Account) to mint
 *   short-lived OAuth2 Bearer tokens scoped to `firebase.messaging`.
 * - Dispatches via FCM HTTP v1 API:
 *     POST https://fcm.googleapis.com/v1/projects/{projectId}/messages:send
 * - Two high-leverage sovereign push methods:
 *     1. `sendVoipCallPush({ fcmToken, callData })`
 *        -> Android HIGH priority, TTL 30s, DATA-ONLY payload so Android
 *           TelecomManager / ConnectionService wakes instantly in Doze mode
 *           without showing a duplicate OS notification banner.
 *     2. `sendWidgetSyncPush({ fcmTokens, payload })`
 *        -> Instant Pixel Glance Widget refresh on presence toggle, hot lead,
 *           or AI Guarded Autopilot approval draft.
 * - Gracefully degrades with structured logs when FCM credentials are not
 *   configured locally (zero crashes during offline/local dev).
 * ============================================================================
 */

const fs = require('fs');

function getGoogleAuthClass() {
  try {
    return require('google-auth-library').GoogleAuth;
  } catch (_) {
    return null;
  }
}

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const DEFAULT_PROJECT_ID = 'rhive-quantum-quoter';
const VOIP_PUSH_TTL = '30s';
const WIDGET_SYNC_TTL = '300s';

/**
 * FCM HTTP v1 requires every value in `message.data` to be a string.
 * Strips null/undefined values and serializes primitives/objects deterministically.
 */
function stringifyFcmData(input = {}) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const [key, val] of Object.entries(input)) {
    if (val === undefined || val === null) continue;
    if (typeof val === 'string') {
      out[key] = val;
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      out[key] = String(val);
    } else {
      try {
        out[key] = JSON.stringify(val);
      } catch (_) {
        out[key] = String(val);
      }
    }
  }
  return out;
}

/**
 * Build FCM HTTP v1 payload for incoming VoIP call wakeup (Android HIGH priority,
 * 30s TTL, strictly DATA-ONLY — no `notification` block).
 */
function buildVoipCallPayload({ fcmToken, callData = {} }) {
  const data = stringifyFcmData({
    type: 'voip_incoming_call',
    sentAt: new Date().toISOString(),
    ...callData
  });

  return {
    message: {
      token: String(fcmToken).trim(),
      data,
      android: {
        priority: 'HIGH',
        ttl: VOIP_PUSH_TTL,
        direct_boot_ok: true
      }
    }
  };
}

/**
 * Build FCM HTTP v1 payload for Pixel Glance Widget instant sync (DATA-ONLY,
 * coalesced via `collapse_key`).
 */
function buildWidgetSyncPayload({ fcmToken, payload = {}, ttlSeconds = 300 }) {
  const safeTtlSec = Math.min(Math.max(Number(ttlSeconds) || 300, 10), 86400);
  const data = stringifyFcmData({
    type: 'widget_sync',
    syncedAt: new Date().toISOString(),
    ...payload
  });

  return {
    message: {
      token: String(fcmToken).trim(),
      data,
      android: {
        priority: 'HIGH',
        ttl: `${safeTtlSec}s`,
        collapse_key: 'rhive_widget_sync',
        direct_boot_ok: true
      }
    }
  };
}

function isUnregisteredFcmError(httpStatus, errorPayload) {
  if (httpStatus === 404) return true;
  const errCode = errorPayload?.error?.details?.find(d => d?.errorCode)?.errorCode || '';
  const statusStr = errorPayload?.error?.status || '';
  return (
    errCode === 'UNREGISTERED' ||
    errCode === 'INVALID_ARGUMENT' ||
    statusStr === 'NOT_FOUND'
  );
}

/**
 * Create an FCM HTTP v1 Push Service instance (supports full DI for tests).
 */
function createFcmPushService({
  projectId = null,
  env = process.env,
  fetchImpl = global.fetch,
  getAccessToken = null,
  logger = console
} = {}) {
  const resolvedProjectId =
    projectId ||
    env.FIREBASE_PROJECT_ID ||
    env.GOOGLE_CLOUD_PROJECT ||
    DEFAULT_PROJECT_ID;

  let cachedAuth = null;

  function hasLocalCredentialsConfigured() {
    if (typeof getAccessToken === 'function') return true;
    if (env.FCM_SERVICE_ACCOUNT_BASE64 && env.FCM_SERVICE_ACCOUNT_BASE64.trim()) return true;
    if (env.FCM_SERVICE_ACCOUNT_PATH && fs.existsSync(env.FCM_SERVICE_ACCOUNT_PATH)) return true;
    if (env.GOOGLE_APPLICATION_CREDENTIALS && fs.existsSync(env.GOOGLE_APPLICATION_CREDENTIALS)) return true;
    // Cloud Run / GCE / GKE native ADC metadata environment
    if (env.K_SERVICE || env.GCE_METADATA_HOST || env.FUNCTION_TARGET) return true;
    return false;
  }

  async function resolveBearerToken() {
    if (typeof getAccessToken === 'function') {
      return await getAccessToken();
    }

    if (!hasLocalCredentialsConfigured()) {
      return null;
    }

    if (!cachedAuth) {
      const GoogleAuth = getGoogleAuthClass();
      if (!GoogleAuth) {
        return null;
      }
      if (env.FCM_SERVICE_ACCOUNT_BASE64 && env.FCM_SERVICE_ACCOUNT_BASE64.trim()) {
        const raw = Buffer.from(env.FCM_SERVICE_ACCOUNT_BASE64.trim(), 'base64').toString('utf8');
        const credentials = JSON.parse(raw);
        cachedAuth = new GoogleAuth({
          credentials,
          scopes: [FCM_SCOPE]
        });
      } else if (env.FCM_SERVICE_ACCOUNT_PATH && fs.existsSync(env.FCM_SERVICE_ACCOUNT_PATH)) {
        cachedAuth = new GoogleAuth({
          keyFile: env.FCM_SERVICE_ACCOUNT_PATH,
          scopes: [FCM_SCOPE]
        });
      } else {
        cachedAuth = new GoogleAuth({
          scopes: [FCM_SCOPE]
        });
      }
    }

    const client = await cachedAuth.getClient();
    const tokenResp = await client.getAccessToken();
    const token = typeof tokenResp === 'string' ? tokenResp : tokenResp?.token;
    return token || null;
  }

  async function dispatchSingleMessage(fcmMessageBody, { kind, token }) {
    const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(resolvedProjectId)}/messages:send`;

    let accessToken = null;
    try {
      accessToken = await resolveBearerToken();
    } catch (authErr) {
      logger.warn(
        JSON.stringify({
          service: 'fcmPushService',
          event: 'fcm_auth_degraded',
          kind,
          projectId: resolvedProjectId,
          reason: authErr.message
        })
      );
      return {
        success: false,
        degraded: true,
        token,
        reason: `FCM auth unavailable: ${authErr.message}`
      };
    }

    if (!accessToken) {
      logger.warn(
        JSON.stringify({
          service: 'fcmPushService',
          event: 'fcm_credentials_not_configured',
          kind,
          projectId: resolvedProjectId,
          tokenPreview: String(token).slice(0, 12) + '...',
          note: 'Gracefully degraded: set GOOGLE_APPLICATION_CREDENTIALS, FCM_SERVICE_ACCOUNT_BASE64, or run on Cloud Run ADC.'
        })
      );
      return {
        success: false,
        degraded: true,
        token,
        reason: 'FCM credentials not configured locally'
      };
    }

    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(fcmMessageBody)
      });

      const rawText = await res.text();
      let data = {};
      try {
        data = JSON.parse(rawText);
      } catch (_) {
        data = { raw: rawText };
      }

      if (!res.ok) {
        const staleToken = isUnregisteredFcmError(res.status, data);
        logger.warn(
          JSON.stringify({
            service: 'fcmPushService',
            event: 'fcm_send_failed',
            kind,
            httpStatus: res.status,
            staleToken,
            error: data?.error?.message || `HTTP ${res.status}`
          })
        );
        return {
          success: false,
          degraded: false,
          token,
          staleToken,
          httpStatus: res.status,
          error: data?.error?.message || `FCM HTTP ${res.status}`,
          raw: data
        };
      }

      return {
        success: true,
        degraded: false,
        token,
        messageName: data.name || null,
        httpStatus: res.status
      };
    } catch (netErr) {
      logger.warn(
        JSON.stringify({
          service: 'fcmPushService',
          event: 'fcm_network_error',
          kind,
          error: netErr.message
        })
      );
      return {
        success: false,
        degraded: true,
        token,
        error: netErr.message
      };
    }
  }

  /**
   * Send an incoming VoIP call wakeup push to an Android Pixel device
   * (Android HIGH priority, 30s TTL, strictly DATA-ONLY).
   */
  async function sendVoipCallPush({ fcmToken, callData = {} } = {}) {
    const cleanToken = String(fcmToken || '').trim();
    if (!cleanToken) {
      logger.warn(
        JSON.stringify({
          service: 'fcmPushService',
          event: 'voip_push_skipped_no_token',
          callSid: callData?.callSid || null
        })
      );
      return {
        success: false,
        degraded: true,
        reason: 'Missing fcmToken'
      };
    }

    const body = buildVoipCallPayload({ fcmToken: cleanToken, callData });
    return await dispatchSingleMessage(body, {
      kind: 'voip_incoming_call',
      token: cleanToken
    });
  }

  /**
   * Push instant Glance Pixel Widget sync across one or more registered device tokens
   * (e.g., on presence toggle, hot lead arrival, or new Guarded Autopilot approval draft).
   */
  async function sendWidgetSyncPush({ fcmTokens = [], fcmToken = null, payload = {}, ttlSeconds = 300 } = {}) {
    const rawList = [];
    if (Array.isArray(fcmTokens)) rawList.push(...fcmTokens);
    if (fcmToken) rawList.push(fcmToken);

    const uniqueTokens = Array.from(
      new Set(rawList.map(t => String(t || '').trim()).filter(Boolean))
    );

    if (uniqueTokens.length === 0) {
      return {
        success: true,
        degraded: false,
        deliveredCount: 0,
        failedCount: 0,
        staleTokens: [],
        results: []
      };
    }

    const results = await Promise.all(
      uniqueTokens.map(token => {
        const body = buildWidgetSyncPayload({ fcmToken: token, payload, ttlSeconds });
        return dispatchSingleMessage(body, { kind: 'widget_sync', token });
      })
    );

    const deliveredCount = results.filter(r => r.success).length;
    const failedCount = results.length - deliveredCount;
    const staleTokens = results.filter(r => r.staleToken).map(r => r.token);
    const degraded = results.length > 0 && results.every(r => r.degraded);

    return {
      success: deliveredCount > 0,
      degraded,
      deliveredCount,
      failedCount,
      staleTokens,
      results
    };
  }

  return {
    projectId: resolvedProjectId,
    sendVoipCallPush,
    sendWidgetSyncPush
  };
}

const defaultFcmService = createFcmPushService();

module.exports = {
  sendVoipCallPush: defaultFcmService.sendVoipCallPush,
  sendWidgetSyncPush: defaultFcmService.sendWidgetSyncPush,
  createFcmPushService,
  buildVoipCallPayload,
  buildWidgetSyncPayload,
  stringifyFcmData,
  VOIP_PUSH_TTL,
  WIDGET_SYNC_TTL
};
